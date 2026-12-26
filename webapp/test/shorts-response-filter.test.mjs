import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isBrowseResponse,
  isGuideResponse,
  isShortsPath,
  isShortsResponseEntry,
  stripShortsFromBrowseResponse
} from '../src/shorts-response-filter.mjs';

test('recognizes Shorts navigation paths', () => {
  assert.equal(isShortsPath('/shorts/abc'), true);
  assert.equal(isShortsPath('/feed/shorts?bp=123'), true);
  assert.equal(isShortsPath('/watch?v=abc'), false);
});

test('removes Shorts entries from browse responses only', () => {
  const response = {
    contents: {
      items: [
        { videoRenderer: { videoId: 'normal' } },
        { shortsLockupViewModel: { entityId: 'short' } },
        {
          navigationEndpoint: {
            commandMetadata: {
              webCommandMetadata: { url: '/shorts/abc' }
            }
          }
        }
      ]
    }
  };

  assert.equal(isBrowseResponse(response), true);
  assert.equal(stripShortsFromBrowseResponse(response), true);
  assert.deepEqual(response.contents.items, [
    { videoRenderer: { videoId: 'normal' } }
  ]);
});

test('removes YouTube TV Shorts shelves before the virtual list renders', () => {
  const response = {
    contents: {
      tvBrowseRenderer: {
        content: {
          tvSurfaceContentRenderer: {
            content: {
              sectionListRenderer: {
                contents: [
                  {
                    shelfRenderer: {
                      tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_STANDARD',
                      icon: { iconType: 'VIDEO_LIBRARY_WHITE_24' }
                    }
                  },
                  {
                    shelfRenderer: {
                      tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_SHORTS',
                      icon: { iconType: 'YOUTUBE_SHORTS_FILL_24' }
                    }
                  }
                ]
              }
            }
          }
        }
      }
    }
  };

  const contents =
    response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content
      .sectionListRenderer.contents;

  assert.equal(isBrowseResponse(response), true);
  assert.equal(stripShortsFromBrowseResponse(response), true);
  assert.equal(contents.length, 1);
  assert.equal(
    contents[0].shelfRenderer.tvhtml5ShelfRendererType,
    'TVHTML5_SHELF_RENDERER_TYPE_STANDARD'
  );
});

test('recognizes the YouTube TV Shorts icon as a fallback shelf marker', () => {
  const response = {
    contents: {
      items: [
        {
          shelfRenderer: {
            icon: { iconType: 'YOUTUBE_SHORTS_FILL_24' }
          }
        },
        {
          shelfRenderer: {
            icon: { iconType: 'VIDEO_LIBRARY_WHITE_24' }
          }
        }
      ]
    }
  };

  assert.equal(stripShortsFromBrowseResponse(response), true);
  assert.equal(response.contents.items.length, 1);
  assert.equal(
    response.contents.items[0].shelfRenderer.icon.iconType,
    'VIDEO_LIBRARY_WHITE_24'
  );
});

test('does not classify direct player responses as browse responses', () => {
  const playerResponse = {
    videoDetails: { videoId: 'short-video' },
    streamingData: { formats: [] },
    contents: { shortsLockupViewModel: {} }
  };

  assert.equal(isBrowseResponse(playerResponse), false);
  assert.equal(isGuideResponse(playerResponse), false);

  const playerWithCommands = {
    videoDetails: { videoId: 'short-video' },
    onResponseReceivedCommands: [{ appendContinuationItemsAction: {} }]
  };
  assert.equal(isBrowseResponse(playerWithCommands), false);

  const directReelWatch = {
    playerResponse: {
      videoDetails: { videoId: 'short-video' },
      streamingData: { formats: [] }
    },
    replacementEndpoint: {
      reelWatchEndpoint: { videoId: 'short-video' }
    }
  };
  assert.equal(isBrowseResponse(directReelWatch), false);
  assert.equal(isGuideResponse(directReelWatch), false);
});

test('removes FEshorts navigation entries but keeps ordinary browse entries', () => {
  const response = {
    onResponseReceivedActions: [
      {
        navigationEndpoint: {
          browseEndpoint: { browseId: 'FEshorts' }
        }
      },
      {
        navigationEndpoint: {
          browseEndpoint: { browseId: 'FEsubscriptions' }
        }
      }
    ]
  };

  assert.equal(stripShortsFromBrowseResponse(response), true);
  assert.deepEqual(response.onResponseReceivedActions, [
    {
      navigationEndpoint: {
        browseEndpoint: { browseId: 'FEsubscriptions' }
      }
    }
  ]);
});

test('removes Shorts from the YouTube TV guide before navigation renders', () => {
  const response = {
    items: [
      {
        guideSectionRenderer: {
          items: [
            {
              guideEntryRenderer: {
                navigationEndpoint: {
                  browseEndpoint: { browseId: 'FEtopics' }
                },
                icon: { iconType: 'WHAT_TO_WATCH' },
                formattedTitle: { simpleText: 'Startseite' }
              }
            },
            {
              guideEntryRenderer: {
                navigationEndpoint: {
                  reelWatchEndpoint: {
                    overlay: {
                      reelPlayerOverlayRenderer: {
                        style: 'REEL_PLAYER_OVERLAY_STYLE_SHORTS'
                      }
                    },
                    watchEndpointSource:
                      'REEL_WATCH_ENDPOINT_SOURCE_SHORTS_PIVOT_BAR',
                    videoType: 'REEL_VIDEO_TYPE_VIDEO'
                  }
                },
                icon: { iconType: 'YOUTUBE_SHORTS_FILL_24' },
                formattedTitle: { simpleText: 'Shorts' }
              }
            },
            {
              guideEntryRenderer: {
                navigationEndpoint: {
                  browseEndpoint: { browseId: 'FEsubscriptions' }
                },
                icon: { iconType: 'SUBSCRIPTIONS' },
                formattedTitle: { simpleText: 'Abos' }
              }
            }
          ]
        }
      }
    ]
  };

  assert.equal(isBrowseResponse(response), false);
  assert.equal(isGuideResponse(response), true);
  assert.equal(stripShortsFromBrowseResponse(response), true);

  const items = response.items[0].guideSectionRenderer.items;
  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map((item) => item.guideEntryRenderer.icon.iconType),
    ['WHAT_TO_WATCH', 'SUBSCRIPTIONS']
  );
});

test('filters TVHTML5 search responses with mixed shelves, Shorts grid shelves, and Shorts-only shelves', () => {
  const organicTile = {
    tileRenderer: {
      style: 'TILE_STYLE_YTLR_DEFAULT',
      contentType: 'TILE_CONTENT_TYPE_VIDEO',
      onSelectCommand: { watchEndpoint: { videoId: 'organic-1' } }
    }
  };
  const organicLockup = {
    lockupViewModel: {
      contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      rendererContext: {
        commandContext: {
          onTap: {
            innertubeCommand: { watchEndpoint: { videoId: 'organic-2' } }
          }
        }
      }
    }
  };

  const searchResponse = {
    contents: {
      sectionListRenderer: {
        contents: [
          {
            shelfRenderer: {
              tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_SHORTS_GRID',
              content: {
                gridRenderer: {
                  items: [
                    {
                      tileRenderer: {
                        onSelectCommand: {
                          reelWatchEndpoint: { videoId: 'grid-short-1' }
                        }
                      }
                    }
                  ]
                }
              }
            }
          },
          {
            shelfRenderer: {
              tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_STANDARD',
              content: {
                horizontalListRenderer: {
                  items: [
                    {
                      tileRenderer: {
                        onSelectCommand: {
                          reelWatchEndpoint: { videoId: 'plain-reel-1' }
                        }
                      }
                    },
                    organicTile,
                    {
                      tileRenderer: {
                        style: 'TILE_STYLE_YTLR_SHORTS'
                      }
                    },
                    {
                      tileRenderer: {
                        contentType: 'TILE_CONTENT_TYPE_SHORTS'
                      }
                    },
                    {
                      tileRenderer: {
                        tvhtml5ShelfRendererType: 'TVHTML5_TILE_RENDERER_TYPE_SHORTS'
                      }
                    },
                    organicLockup,
                    {
                      lockupViewModel: {
                        contentType: 'LOCKUP_CONTENT_TYPE_SHORT'
                      }
                    }
                  ]
                }
              }
            }
          },
          {
            itemSectionRenderer: {
              contents: [
                {
                  shelfRenderer: {
                    tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_STANDARD',
                    content: {
                      horizontalListRenderer: {
                        items: [
                          {
                            tileRenderer: {
                              onSelectCommand: {
                                reelWatchEndpoint: { videoId: 'only-short-1' }
                              }
                            }
                          },
                          {
                            lockupViewModel: {
                              rendererContext: {
                                commandContext: {
                                  onTap: {
                                    innertubeCommand: {
                                      reelWatchEndpoint: { videoId: 'only-short-2' }
                                    }
                                  }
                                }
                              }
                            }
                          }
                        ]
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
  };

  assert.equal(isBrowseResponse(searchResponse), true);
  assert.equal(stripShortsFromBrowseResponse(searchResponse), true);

  const sections = searchResponse.contents.sectionListRenderer.contents;
  assert.equal(sections.length, 1);
  assert.deepEqual(
    sections[0].shelfRenderer.content.horizontalListRenderer.items,
    [organicTile, organicLockup]
  );
});

test('detects all lockupViewModel and plain reelWatchEndpoint Shorts shapes', () => {
  const shortEntries = [
    {
      lockupViewModel: {
        contentType: 'LOCKUP_CONTENT_TYPE_SHORT'
      }
    },
    {
      lockupViewModel: {
        rendererContext: {
          commandContext: {
            onTap: {
              innertubeCommand: {
                reelWatchEndpoint: { videoId: 'lvm-rc-1' }
              }
            }
          }
        }
      }
    },
    {
      lockupViewModel: {
        onTap: {
          innertubeCommand: {
            reelWatchEndpoint: { videoId: 'lvm-direct-1' }
          }
        }
      }
    },
    {
      richItemRenderer: {
        content: {
          lockupViewModel: {
            contentType: 'LOCKUP_CONTENT_TYPE_SHORT'
          }
        }
      }
    },
    {
      richItemRenderer: {
        content: {
          lockupViewModel: {
            rendererContext: {
              commandContext: {
                onTap: {
                  innertubeCommand: {
                    reelWatchEndpoint: { videoId: 'rich-lvm-1' }
                  }
                }
              }
            }
          }
        }
      }
    },
    {
      videoRenderer: {
        videoId: 'plain-video-short',
        navigationEndpoint: {
          reelWatchEndpoint: { videoId: 'plain-video-short' }
        }
      }
    },
    {
      tileRenderer: {
        navigationEndpoint: {
          reelWatchEndpoint: { videoId: 'plain-tile-short' }
        }
      }
    }
  ];

  for (const entry of shortEntries) {
    assert.equal(isShortsResponseEntry(entry), true);
  }
});

test('filters search continuations via continuationContents and onResponseReceivedCommands', () => {
  const organic = {
    tileRenderer: {
      onSelectCommand: { watchEndpoint: { videoId: 'cont-organic' } }
    }
  };
  const shortTile = {
    tileRenderer: {
      onSelectCommand: { reelWatchEndpoint: { videoId: 'cont-short' } }
    }
  };

  const continuationResponse = {
    continuationContents: {
      sectionListContinuation: {
        contents: [
          {
            shelfRenderer: {
              content: {
                horizontalListRenderer: {
                  items: [shortTile]
                }
              }
            }
          },
          {
            shelfRenderer: {
              content: {
                horizontalListRenderer: {
                  items: [shortTile, organic]
                }
              }
            }
          }
        ],
        continuations: [
          { nextContinuationData: { continuation: 'next-page-token' } }
        ]
      }
    }
  };

  assert.equal(isBrowseResponse(continuationResponse), true);
  assert.equal(stripShortsFromBrowseResponse(continuationResponse), true);
  const contSections =
    continuationResponse.continuationContents.sectionListContinuation.contents;
  assert.equal(contSections.length, 1);
  assert.deepEqual(
    contSections[0].shelfRenderer.content.horizontalListRenderer.items,
    [organic]
  );
  assert.equal(
    continuationResponse.continuationContents.sectionListContinuation
      .continuations.length,
    1
  );

  const commandsResponse = {
    onResponseReceivedCommands: [
      {
        appendContinuationItemsAction: {
          continuationItems: [
            {
              shelfRenderer: {
                tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_SHORTS_GRID'
              }
            },
            {
              richSectionRenderer: {
                content: {
                  reelShelfRenderer: { items: [shortTile] }
                }
              }
            },
            {
              richItemRenderer: {
                content: {
                  lockupViewModel: {
                    onTap: {
                      innertubeCommand: {
                        reelWatchEndpoint: { videoId: 'cmd-short' }
                      }
                    }
                  }
                }
              }
            },
            organic
          ]
        }
      }
    ]
  };

  assert.equal(isBrowseResponse(commandsResponse), true);
  assert.equal(stripShortsFromBrowseResponse(commandsResponse), true);
  assert.deepEqual(
    commandsResponse.onResponseReceivedCommands[0].appendContinuationItemsAction
      .continuationItems,
    [organic]
  );
});

test('drops emptied shelf lists even with continuations while preserving section continuations, mixed shelves, and originally empty shelves', () => {
  const shortTile = {
    tileRenderer: {
      onSelectCommand: { reelWatchEndpoint: { videoId: 's1' } }
    }
  };
  const organicTile = {
    tileRenderer: {
      onSelectCommand: { watchEndpoint: { videoId: 'v1' } }
    }
  };
  const originallyEmptyShelf = {
    shelfRenderer: {
      headerRenderer: { title: 'Originally empty' },
      content: {
        horizontalListRenderer: {
          items: [],
          continuations: [
            { nextContinuationData: { continuation: 'orig-empty-token' } }
          ]
        }
      }
    }
  };
  const originallyEmptySection = {
    itemSectionRenderer: {
      contents: []
    }
  };
  const mixedShelfWithContinuation = {
    shelfRenderer: {
      headerRenderer: { title: 'Mixed paginated shelf' },
      content: {
        horizontalListRenderer: {
          items: [shortTile, organicTile],
          continuations: [
            { nextContinuationData: { continuation: 'mixed-shelf-token' } }
          ]
        }
      }
    }
  };
  const emptiedHorizontalShelfWithContinuation = {
    shelfRenderer: {
      headerRenderer: { title: 'Resultados da pesquisa para "shorts"' },
      content: {
        horizontalListRenderer: {
          items: [shortTile],
          continuations: [
            { nextContinuationData: { continuation: 'shelf-token' } }
          ]
        }
      }
    }
  };
  const emptiedGridShelfWithContinuation = {
    shelfRenderer: {
      content: {
        gridRenderer: {
          items: [shortTile],
          continuations: [
            { nextContinuationData: { continuation: 'grid-token' } }
          ]
        }
      }
    }
  };
  const emptiedVerticalShelfWithContinuation = {
    shelfRenderer: {
      content: {
        verticalListRenderer: {
          items: [shortTile],
          continuations: [
            { nextContinuationData: { continuation: 'vertical-token' } }
          ]
        }
      }
    }
  };
  const emptiedExpandedShelfWithContinuation = {
    shelfRenderer: {
      content: {
        expandedShelfContentsRenderer: {
          items: [shortTile],
          continuations: [
            { nextContinuationData: { continuation: 'expanded-token' } }
          ]
        }
      }
    }
  };
  const emptiedRichSectionWithListContinuation = {
    richSectionRenderer: {
      content: {
        horizontalListRenderer: {
          items: [shortTile],
          continuations: [
            { nextContinuationData: { continuation: 'rich-list-token' } }
          ]
        }
      }
    }
  };
  const emptiedSectionWithContinuation = {
    itemSectionRenderer: {
      contents: [
        {
          shelfRenderer: {
            content: {
              horizontalListRenderer: {
                items: [shortTile],
                continuations: [
                  { nextContinuationData: { continuation: 'nested-shelf-token' } }
                ]
              }
            }
          }
        }
      ],
      continuations: [
        { nextContinuationData: { continuation: 'section-token' } }
      ]
    }
  };
  const emptiedShelfWithEmptyContinuationsArray = {
    shelfRenderer: {
      content: {
        horizontalListRenderer: {
          items: [shortTile],
          continuations: []
        }
      }
    }
  };
  const emptiedRichSection = {
    richSectionRenderer: {
      content: {
        richShelfRenderer: {
          contents: [
            {
              richItemRenderer: {
                content: {
                  lockupViewModel: { contentType: 'LOCKUP_CONTENT_TYPE_SHORT' }
                }
              }
            }
          ]
        }
      }
    }
  };
  const emptiedRichItemWithNestedShelf = {
    richItemRenderer: {
      content: {
        horizontalListRenderer: {
          items: [shortTile]
        }
      }
    }
  };

  const response = {
    contents: {
      sectionListRenderer: {
        continuations: [
          { nextContinuationData: { continuation: 'page-2-token' } }
        ],
        contents: [
          originallyEmptyShelf,
          originallyEmptySection,
          mixedShelfWithContinuation,
          emptiedHorizontalShelfWithContinuation,
          emptiedGridShelfWithContinuation,
          emptiedVerticalShelfWithContinuation,
          emptiedExpandedShelfWithContinuation,
          emptiedRichSectionWithListContinuation,
          emptiedSectionWithContinuation,
          emptiedShelfWithEmptyContinuationsArray,
          emptiedRichSection,
          emptiedRichItemWithNestedShelf
        ]
      }
    }
  };

  assert.equal(stripShortsFromBrowseResponse(response), true);

  const sectionList = response.contents.sectionListRenderer;
  assert.deepEqual(sectionList.continuations, [
    { nextContinuationData: { continuation: 'page-2-token' } }
  ]);

  const remaining = sectionList.contents;
  assert.equal(remaining.length, 4);
  assert.strictEqual(remaining[0], originallyEmptyShelf);
  assert.strictEqual(remaining[1], originallyEmptySection);
  assert.strictEqual(remaining[2], mixedShelfWithContinuation);
  assert.deepEqual(
    remaining[2].shelfRenderer.content.horizontalListRenderer.items,
    [organicTile]
  );
  assert.deepEqual(
    remaining[2].shelfRenderer.content.horizontalListRenderer.continuations,
    [{ nextContinuationData: { continuation: 'mixed-shelf-token' } }]
  );
  assert.strictEqual(remaining[3], emptiedSectionWithContinuation);
  assert.deepEqual(remaining[3].itemSectionRenderer.contents, []);
  assert.deepEqual(remaining[3].itemSectionRenderer.continuations, [
    { nextContinuationData: { continuation: 'section-token' } }
  ]);
});

test('adjusts selectedIndex and initialSelectedIndex safely on matching primary lists', () => {
  const mkVideo = (id) => ({
    tileRenderer: { onSelectCommand: { watchEndpoint: { videoId: id } } }
  });
  const mkShort = (id) => ({
    tileRenderer: { onSelectCommand: { reelWatchEndpoint: { videoId: id } } }
  });

  const response = {
    contents: {
      sectionListRenderer: {
        selectedIndex: 2,
        initialSelectedIndex: 2,
        contents: [
          // Index 0: hollow shelf (even with inner list continuations) removed -> shifts sectionListRenderer index 2 -> 1
          {
            shelfRenderer: {
              content: {
                horizontalListRenderer: {
                  continuations: [
                    { nextContinuationData: { continuation: 'dropped-shelf-tok' } }
                  ],
                  items: [mkShort('hollow-1')]
                }
              }
            }
          },
          // Index 1 -> becomes 0: earlier Shorts removed shifts selectedIndex 3 -> 1, initialSelectedIndex 2 -> 0
          {
            shelfRenderer: {
              content: {
                horizontalListRenderer: {
                  selectedIndex: 3,
                  initialSelectedIndex: 2,
                  items: [
                    mkShort('s0'),
                    mkShort('s1'),
                    mkVideo('v2'),
                    mkVideo('v3')
                  ]
                }
              }
            }
          },
          // Index 2 -> becomes 1: selectedIndex 0 stays 0, initialSelectedIndex -1 stays -1
          {
            shelfRenderer: {
              content: {
                horizontalListRenderer: {
                  selectedIndex: 0,
                  initialSelectedIndex: -1,
                  items: [mkShort('s-first'), mkVideo('v-second')]
                }
              }
            }
          },
          // Index 3 -> becomes 2: emptied section with vertical continuations keeps 0 at 0 and -1 at -1
          {
            itemSectionRenderer: {
              selectedIndex: 0,
              initialSelectedIndex: -1,
              continuations: [{ nextContinuationData: { continuation: 't' } }],
              contents: [mkShort('only-s')]
            }
          },
          // Index 4 -> becomes 3: removing selected last item clamps to newLen - 1
          {
            shelfRenderer: {
              content: {
                horizontalListRenderer: {
                  selectedIndex: 2,
                  initialSelectedIndex: -1,
                  items: [mkVideo('v-a'), mkVideo('v-b'), mkShort('s-last')]
                }
              }
            }
          },
          // Index 5 -> becomes 4: removing from a non-primary array does not alter selectedIndex
          {
            shelfRenderer: {
              content: {
                horizontalListRenderer: {
                  selectedIndex: 1,
                  initialSelectedIndex: 1,
                  items: [mkVideo('v-only-1'), mkVideo('v-only-2')],
                  sideBadges: [mkShort('unrelated-array')]
                }
              }
            }
          }
        ]
      }
    }
  };

  assert.equal(stripShortsFromBrowseResponse(response), true);

  const sectionList = response.contents.sectionListRenderer;
  assert.equal(sectionList.selectedIndex, 1);
  assert.equal(sectionList.initialSelectedIndex, 1);
  assert.equal(sectionList.contents.length, 5);

  const list0 = sectionList.contents[0].shelfRenderer.content.horizontalListRenderer;
  assert.equal(list0.selectedIndex, 1);
  assert.equal(list0.initialSelectedIndex, 0);
  assert.deepEqual(
    list0.items.map((item) => item.tileRenderer.onSelectCommand.watchEndpoint.videoId),
    ['v2', 'v3']
  );

  const list1 = sectionList.contents[1].shelfRenderer.content.horizontalListRenderer;
  assert.equal(list1.selectedIndex, 0);
  assert.equal(list1.initialSelectedIndex, -1);

  const section2 = sectionList.contents[2].itemSectionRenderer;
  assert.equal(section2.contents.length, 0);
  assert.equal(section2.selectedIndex, 0);
  assert.equal(section2.initialSelectedIndex, -1);

  const list3 = sectionList.contents[3].shelfRenderer.content.horizontalListRenderer;
  assert.equal(list3.selectedIndex, 1);
  assert.equal(list3.initialSelectedIndex, -1);

  const list4 = sectionList.contents[4].shelfRenderer.content.horizontalListRenderer;
  assert.equal(list4.selectedIndex, 1);
  assert.equal(list4.initialSelectedIndex, 1);
  assert.deepEqual(list4.sideBadges, []);
});

test('has zero false positives on organic videos, live streams, playlists, and channels', () => {
  const organicResponse = {
    contents: {
      sectionListRenderer: {
        selectedIndex: 1,
        contents: [
          {
            shelfRenderer: {
              tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_STANDARD',
              headerRenderer: {
                shelfHeaderRenderer: {
                  title: { simpleText: 'Top results for "running shorts"' }
                }
              },
              content: {
                horizontalListRenderer: {
                  selectedIndex: 0,
                  initialSelectedIndex: -1,
                  items: [
                    {
                      tileRenderer: {
                        style: 'TILE_STYLE_YTLR_DEFAULT',
                        contentType: 'TILE_CONTENT_TYPE_VIDEO',
                        metadata: {
                          tileMetadataRenderer: {
                            title: { simpleText: 'Best Running Shorts Review' }
                          }
                        },
                        onSelectCommand: {
                          watchEndpoint: { videoId: 'video-1' },
                          commandMetadata: {
                            webCommandMetadata: { url: '/watch?v=video-1' }
                          }
                        }
                      }
                    },
                    {
                      tileRenderer: {
                        contentType: 'TILE_CONTENT_TYPE_VIDEO',
                        metadata: {
                          tileMetadataRenderer: {
                            badges: [{ metadataBadgeRenderer: { label: 'LIVE' } }]
                          }
                        },
                        onSelectCommand: {
                          watchEndpoint: { videoId: 'live-1' }
                        }
                      }
                    },
                    {
                      lockupViewModel: {
                        contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                        rendererContext: {
                          commandContext: {
                            onTap: {
                              innertubeCommand: {
                                watchEndpoint: { videoId: 'lvm-video-1' }
                              }
                            }
                          }
                        }
                      }
                    },
                    {
                      lockupViewModel: {
                        contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
                        rendererContext: {
                          commandContext: {
                            onTap: {
                              innertubeCommand: {
                                watchPlaylistEndpoint: { playlistId: 'PL123' }
                              }
                            }
                          }
                        }
                      }
                    },
                    {
                      tileRenderer: {
                        contentType: 'TILE_CONTENT_TYPE_CHANNEL',
                        onSelectCommand: {
                          browseEndpoint: { browseId: 'UC123456' }
                        }
                      }
                    },
                    {
                      channelRenderer: {
                        channelId: 'UC123456',
                        navigationEndpoint: {
                          browseEndpoint: { browseId: 'UC123456' }
                        }
                      }
                    },
                    {
                      videoRenderer: {
                        videoId: 'video-2',
                        title: { simpleText: 'Documentary about Shorts' },
                        navigationEndpoint: {
                          watchEndpoint: { videoId: 'video-2' }
                        }
                      }
                    }
                  ]
                }
              }
            }
          }
        ]
      }
    }
  };

  const snapshot = structuredClone(organicResponse);
  assert.equal(isBrowseResponse(organicResponse), true);
  assert.equal(stripShortsFromBrowseResponse(organicResponse), false);
  assert.deepEqual(organicResponse, snapshot);
});
