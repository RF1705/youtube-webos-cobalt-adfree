import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
    applyLabelTypography,
    findLikeLabel,
    readLabelTypography,
    resolveDislikeCountTypography
} from '../src/returnyoutubedislike-typography.mjs';

function createMockButton(label, parentElement = null) {
    return {
        parentElement,
        querySelector(selector) {
            return selector === 'yt-formatted-string' ? label : null;
        }
    };
}

test('matches the native Like button typography in the same action bar', () => {
    const likeLabel = { id: 'like-label' };
    const dislikeLabel = { id: 'dislike-label' };
    const likeButton = createMockButton(likeLabel);
    const actionBar = {
        querySelector(selector) {
            return selector === '[idomkey="like-button"]' ? likeButton : null;
        }
    };
    const dislikeButton = createMockButton(dislikeLabel, actionBar);
    const styles = new Map([
        [
            likeLabel,
            {
                fontSize: '16px',
                lineHeight: '20px',
                fontWeight: '500',
                letterSpacing: '0.2px'
            }
        ],
        [
            dislikeLabel,
            {
                fontSize: '0px',
                lineHeight: '0px',
                fontWeight: '500',
                letterSpacing: '0px'
            }
        ]
    ]);

    const typography = resolveDislikeCountTypography({
        dislikeButton,
        dislikeLabel,
        getComputedStyleFn: (el) => styles.get(el) || null
    });

    assert.deepEqual(typography, {
        fontSize: '16px',
        lineHeight: '20px',
        fontWeight: '500',
        letterSpacing: '0.2px'
    });

    const countSpan = { style: {} };
    applyLabelTypography(countSpan, typography);
    assert.deepEqual(countSpan.style, {
        fontSize: '16px',
        lineHeight: '20px',
        fontWeight: '500',
        letterSpacing: '0.2px'
    });
});

test('falls back to document-level Like button query when parent container has no Like button', () => {
    const likeLabel = { id: 'doc-like-label' };
    const likeButton = createMockButton(likeLabel);
    const dislikeButton = createMockButton({ id: 'dislike-label' }, { querySelector: () => null });
    const doc = {
        querySelector(selector) {
            return selector === '[idomkey="like-button"]' ? likeButton : null;
        }
    };

    assert.equal(findLikeLabel(dislikeButton, doc), likeLabel);
});

test('falls back to the Dislike label before show-count collapses it, then preserves cached typography', () => {
    const dislikeLabel = { id: 'dislike-label' };
    const dislikeButton = createMockButton(dislikeLabel, { querySelector: () => null });
    const emptyDoc = { querySelector: () => null };

    const initialTypography = resolveDislikeCountTypography({
        dislikeButton,
        dislikeLabel,
        doc: emptyDoc,
        getComputedStyleFn: () => ({
            fontSize: '18px',
            lineHeight: 'normal',
            fontWeight: '400',
            letterSpacing: 'normal'
        })
    });

    assert.deepEqual(initialTypography, {
        fontSize: '18px',
        lineHeight: 'normal',
        fontWeight: '400',
        letterSpacing: 'normal'
    });

    const collapsedTypography = resolveDislikeCountTypography({
        dislikeButton,
        dislikeLabel,
        cachedTypography: initialTypography,
        doc: emptyDoc,
        getComputedStyleFn: () => ({
            fontSize: '0px',
            lineHeight: '0px',
            fontWeight: '400',
            letterSpacing: '0px'
        })
    });

    assert.deepEqual(collapsedTypography, initialTypography);
});

test('ignores invalid or unavailable computed styles safely', () => {
    assert.equal(
        readLabelTypography({ id: 'label' }, () => ({ fontSize: '0px', lineHeight: '0px' })),
        null
    );
    assert.equal(
        readLabelTypography({ id: 'label' }, () => {
            throw new Error('detached');
        }),
        null
    );
    assert.equal(readLabelTypography(null, () => ({ fontSize: '18px' })), null);
});

test('returnyoutubedislike.css does not override count span typography with hardcoded !important pixel sizes', () => {
    const css = readFileSync(new URL('../src/returnyoutubedislike.css', import.meta.url), 'utf8');
    const ruleMatch = css.match(/\.ytaf-ryd-count-span\s*\{([^}]*)\}/);

    assert.ok(ruleMatch, 'expected .ytaf-ryd-count-span CSS rule');
    const ruleBody = ruleMatch[1];

    assert.doesNotMatch(ruleBody, /font-size\s*:\s*[^;]*px/i);
    assert.doesNotMatch(ruleBody, /font-size\s*:\s*[^;]*!important/i);
    assert.doesNotMatch(ruleBody, /line-height\s*:\s*[^;]*px/i);
    assert.doesNotMatch(ruleBody, /line-height\s*:\s*[^;]*!important/i);
});
