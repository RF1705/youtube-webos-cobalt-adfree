import assert from 'node:assert/strict';
import test from 'node:test';
import {
  stripAdditionalYouTubeAds,
  stripYouTubeAds
} from '../src/ad-response-filter.mjs';

function videoTile(id, extra = {}) {
  return {
    tileRenderer: {
      style: 'TILE_STYLE_YTLR_DEFAULT',
      contentType: 'TILE_CONTENT_TYPE_VIDEO',
      contentId: id,
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: `Video ${id}` }
        }
      },
      onSelectCommand: { watchEndpoint: { videoId: id } },
      ...extra
    }
  };
}

function shelf(title, items, extraList = {}, extraShelf = {}) {
  return {
    shelfRenderer: {
      title: { simpleText: title },
      ...extraShelf,
      content: {
        horizontalListRenderer: {
          ...extraList,
          items
        }
      }
    }
  };
}

function homeResponse(contents, header) {
  return {
    contents: {
      tvBrowseRenderer: {
        content: {
          tvSurfaceContentRenderer: {
            ...(header ? { header } : {}),
            content: {
              sectionListRenderer: {
                contents
              }
            }
          }
        }
      }
    }
  };
}

function homeRows(response) {
  return response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer
    .content.sectionListRenderer.contents;
}

test('strips #1 top-left TILE_CONTENT_TYPE_VIDEO_AD tile on Home and keeps selectedIndex at 0', () => {
  const adTile = videoTile('sponsored01', {
    contentType: 'TILE_CONTENT_TYPE_VIDEO_AD'
  });
  const firstReal = videoTile('realVideo01');
  const secondReal = videoTile('realVideo02');
  const response = homeResponse([
    shelf('Recommended', [adTile, firstReal, secondReal], {
      selectedIndex: 0,
      initialSelectedIndex: 0
    })
  ]);

  assert.equal(stripAdditionalYouTubeAds(response), true);
  const firstShelfList =
    homeRows(response)[0].shelfRenderer.content.horizontalListRenderer;
  assert.deepEqual(
    firstShelfList.items.map((item) => item.tileRenderer.contentId),
    ['realVideo01', 'realVideo02']
  );
  assert.equal(firstShelfList.selectedIndex, 0);
  assert.equal(firstShelfList.initialSelectedIndex, 0);
});

test('strips all TVHTML5 and InnerTube feed ad renderer variants at depth > 8', () => {
  const adEntries = [
    { adSlotRenderer: { adSlotMetadata: { slotId: 'slot-1' } } },
    { tvMastheadRenderer: { title: 'masthead' } },
    { tvMastheadAutoplayVideoRenderer: { videoId: 'ad-auto' } },
    { promoShelfRenderer: { title: 'YouTube Premium' } },
    { inFeedAdLayoutRenderer: { renderingContent: {} } },
    { promotedSparklesWebRenderer: { title: 'Sparkles' } },
    { promotedSparklesTextSearchRenderer: { title: 'Search Sparkles' } },
    { displayAdRenderer: { title: 'Display Ad' } },
    { promotedVideoRenderer: { videoId: 'promo-1' } },
    { compactPromotedVideoRenderer: { videoId: 'promo-2' } },
    { adPlacementRenderer: { config: {} } },
    { adActionInterstitialRenderer: { title: 'Interstitial' } }
  ];
  const keep = videoTile('organic0001');
  const response = {
    contents: {
      tvBrowseRenderer: {
        content: {
          tvSecondaryNavRenderer: {
            sections: [
              {
                tvSecondaryNavSectionRenderer: {
                  tabs: [
                    {
                      tabRenderer: {
                        content: {
                          tvSurfaceContentRenderer: {
                            header: { tvMastheadRenderer: { title: 'top-ad' } },
                            content: {
                              sectionListRenderer: {
                                contents: [
                                  ...adEntries,
                                  shelf('Recommended', [...adEntries, keep])
                                ]
                              }
                            }
                          }
                        }
                      }
                    }
                  ]
                }
              }
            ]
          }
        }
      }
    }
  };

  assert.equal(stripAdditionalYouTubeAds(response), true);
  const surface =
    response.contents.tvBrowseRenderer.content.tvSecondaryNavRenderer
      .sections[0].tvSecondaryNavSectionRenderer.tabs[0].tabRenderer.content
      .tvSurfaceContentRenderer;
  assert.equal(surface.header, undefined);
  assert.equal(surface.content.sectionListRenderer.contents.length, 1);
  assert.deepEqual(
    surface.content.sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items,
    [keep]
  );
});

test('strips tiles and lockups with explicit ad badges, metadata, or click commands', () => {
  const keep = videoTile('normal00001');
  const items = [
    videoTile('adBadgeStyle', {
      metadata: {
        tileMetadataRenderer: {
          lines: [
            {
              lineRenderer: {
                items: [
                  {
                    lineItemRenderer: {
                      badge: {
                        metadataBadgeRenderer: {
                          style: 'BADGE_STYLE_TYPE_AD',
                          label: 'Sponsored'
                        }
                      }
                    }
                  }
                ]
              }
            }
          ]
        }
      }
    }),
    videoTile('adBadgeRendererTile', {
      badges: [{ adBadgeRenderer: { text: { simpleText: 'Ad' } } }]
    }),
    videoTile('adClickTile', {
      onSelectCommand: { adClickCommand: { url: 'https://example.com' } }
    }),
    {
      lockupViewModel: {
        contentId: 'lockupAd',
        contentImage: {
          thumbnailViewModel: {
            overlays: [
              {
                thumbnailOverlayBadgeViewModel: {
                  thumbnailBadges: [
                    {
                      thumbnailBadgeViewModel: {
                        badgeStyle: 'METADATA_BADGE_STYLE_TYPE_AD'
                      }
                    }
                  ]
                }
              }
            ]
          }
        }
      }
    },
    {
      lockupViewModel: {
        contentId: 'lockupDisclosure',
        metadata: { adDisclosureBannerViewModel: { text: 'Sponsored' } }
      }
    },
    {
      richItemRenderer: {
        content: videoTile('nestedVideoAd', {
          contentType: 'TILE_CONTENT_TYPE_VIDEO_AD'
        })
      }
    },
    keep
  ];
  const response = homeResponse([shelf('Recommended', items)]);

  assert.equal(stripAdditionalYouTubeAds(response), true);
  assert.deepEqual(
    homeRows(response)[0].shelfRenderer.content.horizontalListRenderer.items,
    [keep]
  );
});

test('removes wrappers emptied by ad stripping while preserving originally empty shelves, guest rows, and hideLogo organic shelves', () => {
  const guestRow = {
    feedNudgeRenderer: { title: { simpleText: 'Continue as guest' } }
  };
  const emptyAlready = shelf('Empty already', []);
  const hideLogoOrganic = shelf(
    'Featured Event',
    [videoTile('event000001')],
    {},
    { tvhtml5Metadata: { hideLogo: true } }
  );
  const response = homeResponse(
    [
      { adSlotRenderer: { slotId: 'row-ad' } },
      shelf('Sponsored only', [
        videoTile('adOnly00001', { contentType: 'TILE_CONTENT_TYPE_VIDEO_AD' })
      ]),
      { itemSectionRenderer: { contents: [{ adSlotRenderer: { slotId: 'sec' } }] } },
      { richSectionRenderer: { content: { adSlotRenderer: { slotId: 'rich' } } } },
      guestRow,
      emptyAlready,
      hideLogoOrganic
    ],
    { adSlotRenderer: { slotId: 'header-ad' } }
  );

  assert.equal(stripAdditionalYouTubeAds(response), true);
  assert.equal(
    response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.header,
    undefined
  );
  assert.deepEqual(homeRows(response), [guestRow, emptyAlready, hideLogoOrganic]);
});

test('clamps selectedIndex and initialSelectedIndex safely across all removal positions', () => {
  const ad0 = videoTile('ad0', { contentType: 'TILE_CONTENT_TYPE_VIDEO_AD' });
  const ad1 = { adSlotRenderer: { slotId: 'ad1' } };
  const vid1 = videoTile('vid1');
  const vid2 = videoTile('vid2');

  // Removing index 0 when selectedIndex points to a later item shifts down
  const shiftList = {
    selectedIndex: 2,
    initialSelectedIndex: 2,
    items: [ad0, vid1, vid2]
  };
  stripAdditionalYouTubeAds({ horizontalListRenderer: shiftList });
  assert.equal(shiftList.selectedIndex, 1);
  assert.equal(shiftList.initialSelectedIndex, 1);

  // Removing the last item when selectedIndex pointed to it clamps to length - 1
  const clampEndList = {
    selectedIndex: 1,
    initialSelectedIndex: 1,
    items: [vid1, ad1]
  };
  stripAdditionalYouTubeAds({ horizontalListRenderer: clampEndList });
  assert.equal(clampEndList.selectedIndex, 0);
  assert.equal(clampEndList.initialSelectedIndex, 0);

  // Removing all items clamps to 0, never -1
  const emptyAfterList = {
    selectedIndex: 0,
    initialSelectedIndex: 1,
    items: [ad0, ad1]
  };
  stripAdditionalYouTubeAds({ horizontalListRenderer: emptyAfterList });
  assert.equal(emptyAfterList.items.length, 0);
  assert.equal(emptyAfterList.selectedIndex, 0);
  assert.equal(emptyAfterList.initialSelectedIndex, 0);
});

test('does not false-positive on organic videos titled Sponsored or normal badges', () => {
  const sponsoredTitleVideo = videoTile('organicSpo1', {
    metadata: {
      tileMetadataRenderer: {
        title: { simpleText: 'Sponsored • Why I Stopped Taking Brand Deals' },
        lines: [
          {
            lineRenderer: {
              items: [
                {
                  lineItemRenderer: {
                    badge: {
                      metadataBadgeRenderer: {
                        style: 'BADGE_STYLE_TYPE_SIMPLE',
                        label: '4K'
                      }
                    }
                  }
                }
              ]
            }
          }
        ]
      }
    }
  });
  const liveLockup = {
    lockupViewModel: {
      contentId: 'organicLive1',
      metadata: {
        lockupMetadataViewModel: {
          title: { content: 'Sponsored Content Review (Live)' }
        }
      },
      contentImage: {
        thumbnailViewModel: {
          overlays: [
            {
              thumbnailOverlayBadgeViewModel: {
                thumbnailBadges: [
                  {
                    thumbnailBadgeViewModel: {
                      badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE'
                    }
                  }
                ]
              }
            }
          ]
        }
      }
    }
  };
  const response = homeResponse([
    shelf('Recommended', [sponsoredTitleVideo, liveLockup], {
      selectedIndex: 1
    })
  ]);

  assert.equal(stripAdditionalYouTubeAds(response), false);
  assert.equal(
    homeRows(response)[0].shelfRenderer.content.horizontalListRenderer.items
      .length,
    2
  );
  assert.equal(
    homeRows(response)[0].shelfRenderer.content.horizontalListRenderer
      .selectedIndex,
    1
  );
});

test('stripYouTubeAds continues clearing player ad fields and tvMastheadRenderer', () => {
  const payload = {
    adPlacements: [{ id: 1 }],
    playerAds: [{ id: 2 }],
    adSlots: [{ id: 3 }],
    adBreakParams: 'abc',
    tvMastheadRenderer: { title: 'banner' },
    videoDetails: { videoId: 'normal00001' }
  };

  assert.equal(stripYouTubeAds(payload), true);
  assert.deepEqual(payload.adPlacements, []);
  assert.deepEqual(payload.playerAds, []);
  assert.deepEqual(payload.adSlots, []);
  assert.equal(payload.adBreakParams, null);
  assert.equal(payload.tvMastheadRenderer, undefined);
  assert.equal(payload.videoDetails.videoId, 'normal00001');
});

test('M1: deletes only the ad renderer key when an object also contains organic sibling content/contents', () => {
  const realVideo = videoTile('keep000001');
  const response = {
    contents: {
      tvBrowseRenderer: {
        content: {
          tvSurfaceContentRenderer: {
            tvMastheadRenderer: { title: 'sibling-masthead' },
            header: {
              tvMastheadRenderer: { title: 'header-masthead' },
              channelHeaderRenderer: { title: { simpleText: 'Creator' } }
            },
            content: {
              sectionListRenderer: {
                adSlotRenderer: { slotId: 'sibling-slot' },
                contents: [shelf('Recommended', [realVideo])]
              }
            }
          }
        }
      }
    }
  };

  assert.equal(stripAdditionalYouTubeAds(response), true);
  const surface =
    response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer;
  assert.equal(surface.tvMastheadRenderer, undefined);
  assert.ok(surface.header, 'header with organic sibling must stay');
  assert.equal(surface.header.tvMastheadRenderer, undefined);
  assert.deepEqual(surface.header.channelHeaderRenderer, {
    title: { simpleText: 'Creator' }
  });
  const section = surface.content.sectionListRenderer;
  assert.ok(section, 'sectionListRenderer with organic contents must stay');
  assert.equal(section.adSlotRenderer, undefined);
  assert.deepEqual(
    section.contents[0].shelfRenderer.content.horizontalListRenderer.items,
    [realVideo]
  );
});

test('preserves shelves and item sections that still carry continuations after page 1 ads are stripped', () => {
  const shelfContinuation = [{ nextContinuationData: { continuation: 'tok-1' } }];
  const sectionContinuation = [{ nextContinuationData: { continuation: 'tok-2' } }];
  const shelfWithContinuations = shelf(
    'Recommended',
    [{ adSlotRenderer: { slotId: 'page1-ad' } }],
    { continuations: shelfContinuation }
  );
  const sectionWithContinuations = {
    itemSectionRenderer: {
      contents: [{ adSlotRenderer: { slotId: 'sec-ad' } }],
      continuations: sectionContinuation
    }
  };
  const response = homeResponse([
    shelfWithContinuations,
    sectionWithContinuations
  ]);

  assert.equal(stripAdditionalYouTubeAds(response), true);
  const rows = homeRows(response);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows[0].shelfRenderer.content.horizontalListRenderer.items,
    []
  );
  assert.deepEqual(
    rows[0].shelfRenderer.content.horizontalListRenderer.continuations,
    shelfContinuation
  );
  assert.deepEqual(rows[1].itemSectionRenderer.contents, []);
  assert.deepEqual(
    rows[1].itemSectionRenderer.continuations,
    sectionContinuation
  );
});

test('preserves selectedIndex -1 and only adjusts selection indices for the matching primary list', () => {
  const vid1 = videoTile('v1');
  const vid2 = videoTile('v2');
  const vid3 = videoTile('v3');
  const ad = { adSlotRenderer: { slotId: 'ad' } };

  // -1 sentinel must never be turned into 0
  const sentinelList = {
    selectedIndex: -1,
    initialSelectedIndex: -1,
    items: [ad, vid1]
  };
  stripAdditionalYouTubeAds({ horizontalListRenderer: sentinelList });
  assert.equal(sentinelList.selectedIndex, -1);
  assert.equal(sentinelList.initialSelectedIndex, -1);

  const emptiedSentinelList = {
    selectedIndex: -1,
    initialSelectedIndex: -1,
    items: [ad]
  };
  stripAdditionalYouTubeAds({ horizontalListRenderer: emptiedSentinelList });
  assert.equal(emptiedSentinelList.selectedIndex, -1);
  assert.equal(emptiedSentinelList.initialSelectedIndex, -1);

  // Dual-list safety: mutating auxiliary contents on horizontalListRenderer must not shift selectedIndex
  const dualHorizontal = {
    selectedIndex: 2,
    initialSelectedIndex: 2,
    items: [vid1, vid2, vid3],
    contents: [ad, { feedNudgeRenderer: {} }]
  };
  stripAdditionalYouTubeAds({ horizontalListRenderer: dualHorizontal });
  assert.equal(dualHorizontal.contents.length, 1);
  assert.equal(dualHorizontal.selectedIndex, 2);
  assert.equal(dualHorizontal.initialSelectedIndex, 2);

  // Dual-list safety: mutating auxiliary items on sectionListRenderer must not shift selectedIndex
  const dualSection = {
    selectedIndex: 1,
    contents: [shelf('A', [vid1]), shelf('B', [vid2])],
    items: [ad]
  };
  stripAdditionalYouTubeAds({ sectionListRenderer: dualSection });
  assert.equal(dualSection.items.length, 0);
  assert.equal(dualSection.selectedIndex, 1);
});

test('does not match BADGE_STYLE_TYPE_AD_FREE or METADATA_BADGE_STYLE_AD_FREE_* badges', () => {
  const adFreeTile = videoTile('adFreeVid1', {
    metadata: {
      tileMetadataRenderer: {
        lines: [
          {
            lineRenderer: {
              items: [
                {
                  lineItemRenderer: {
                    badge: {
                      metadataBadgeRenderer: {
                        style: 'BADGE_STYLE_TYPE_AD_FREE',
                        label: 'Ad-free'
                      }
                    }
                  }
                }
              ]
            }
          }
        ]
      }
    }
  });
  const adFreeLockup = {
    lockupViewModel: {
      contentId: 'adFreeLockup1',
      contentImage: {
        thumbnailViewModel: {
          overlays: [
            {
              thumbnailOverlayBadgeViewModel: {
                thumbnailBadges: [
                  {
                    thumbnailBadgeViewModel: {
                      badgeStyle: 'METADATA_BADGE_STYLE_AD_FREE_PROMO'
                    }
                  }
                ]
              }
            }
          ]
        }
      }
    }
  };
  const response = homeResponse([shelf('Recommended', [adFreeTile, adFreeLockup])]);

  assert.equal(stripAdditionalYouTubeAds(response), false);
  assert.equal(
    homeRows(response)[0].shelfRenderer.content.horizontalListRenderer.items
      .length,
    2
  );
});

test('strips TVHTML5 Primetime and featured promo banners while adjusting selectedIndex safely', () => {
  const primetimeBanner = {
    primetimePromoRenderer: {
      headline: { simpleText: 'Stream HBO Max on YouTube' },
      attribution: { simpleText: 'YouTube featured' },
      actionButton: {
        buttonRenderer: {
          text: { simpleText: 'Sign up now' },
          command: { ypcOffersEndpoint: { params: 'hbo-max' } }
        }
      },
      dismissButton: {
        buttonRenderer: {
          text: { simpleText: 'Dismiss' },
          command: { dismissalCommand: { token: 'dismiss-hbo' } }
        }
      }
    }
  };
  const promoRows = [
    primetimeBanner,
    { statementBannerRenderer: { title: { simpleText: 'Featured offer' } } },
    { bannerPromoRenderer: { promoText: { simpleText: 'Try YouTube TV' } } },
    { brandVideoSingletonRenderer: { title: { simpleText: 'Brand spotlight' } } },
    { brandVideoShelfRenderer: { title: { simpleText: 'Brand shelf' } } },
    { mealbarPromoRenderer: { messageTexts: [{ simpleText: 'Try Premium' }] } },
    { compactPromotedItemRenderer: { title: { simpleText: 'Promoted channel' } } }
  ];
  const realShelf = shelf(
    'Recommended',
    [
      { compactPromotedItemRenderer: { title: { simpleText: 'In-shelf promo' } } },
      videoTile('realHome001'),
      videoTile('realHome002')
    ],
    { selectedIndex: 2, initialSelectedIndex: 0 }
  );

  const response = homeResponse(
    [...promoRows, realShelf],
    { primetimePromoRenderer: primetimeBanner.primetimePromoRenderer }
  );
  const section =
    response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content
      .sectionListRenderer;
  section.selectedIndex = 0;
  section.initialSelectedIndex = promoRows.length;

  assert.equal(stripAdditionalYouTubeAds(response), true);
  assert.equal(
    response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.header,
    undefined
  );
  assert.equal(section.contents.length, 1);
  assert.equal(section.selectedIndex, 0);
  assert.equal(section.initialSelectedIndex, 0);

  const list =
    section.contents[0].shelfRenderer.content.horizontalListRenderer;
  assert.deepEqual(
    list.items.map((item) => item.tileRenderer.contentId),
    ['realHome001', 'realHome002']
  );
  assert.equal(list.selectedIndex, 1);
  assert.equal(list.initialSelectedIndex, 0);
});

test('preserves feedNudgeRenderer, alertWithActionsRenderer, backgroundPromoRenderer, and genericPromoRenderer', () => {
  const preservedRows = [
    { feedNudgeRenderer: { title: { simpleText: 'Sign in for recommendations' } } },
    { alertWithActionsRenderer: { alertMessage: { simpleText: 'Account notice' } } },
    { backgroundPromoRenderer: { title: { simpleText: 'No downloads yet' } } },
    { genericPromoRenderer: { title: { simpleText: 'Explore library' } } }
  ];
  const response = homeResponse(preservedRows);

  assert.equal(stripAdditionalYouTubeAds(response), false);
  assert.deepEqual(homeRows(response), preservedRows);
});

test('drops hideLogo upsell shelves with promo/dismiss buttons or no organic videos while preserving organic hideLogo shelves', () => {
  const upsellWithButtons = shelf(
    'YouTube featured',
    [videoTile('previewTrailer01')],
    {},
    {
      tvhtml5Metadata: { hideLogo: true },
      actionButton: {
        buttonRenderer: { text: { simpleText: 'Sign up now' } }
      },
      dismissButton: {
        buttonRenderer: { text: { simpleText: 'Dismiss' } }
      }
    }
  );
  const upsellButtonOnlyShelf = shelf(
    'Primetime Channels',
    [{ buttonRenderer: { text: { simpleText: 'Sign up now' } } }],
    {},
    { tvhtml5Metadata: { hideLogo: true } }
  );
  const upsellClusterShelf = {
    clusterShelfRenderer: {
      tvhtml5Metadata: { hideLogo: true },
      content: {
        tvHeroCardRenderer: {
          title: { simpleText: 'HBO Max' },
          dismissAction: { token: 'dismiss' }
        }
      }
    }
  };
  const organicHideLogoShelf = shelf(
    'Featured Event',
    [videoTile('eventVid001')],
    {},
    { tvhtml5Metadata: { hideLogo: true } }
  );
  const organicHideLogoCluster = {
    clusterShelfRenderer: {
      tvhtml5Metadata: { hideLogo: true },
      content: {
        horizontalListRenderer: {
          items: [videoTile('clusterVid001')]
        }
      }
    }
  };

  const response = homeResponse([
    upsellWithButtons,
    upsellButtonOnlyShelf,
    upsellClusterShelf,
    organicHideLogoShelf,
    organicHideLogoCluster
  ]);
  const section =
    response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content
      .sectionListRenderer;
  section.selectedIndex = 4;

  assert.equal(stripAdditionalYouTubeAds(response), true);
  assert.deepEqual(homeRows(response), [
    organicHideLogoShelf,
    organicHideLogoCluster
  ]);
  assert.equal(section.selectedIndex, 1);
});


