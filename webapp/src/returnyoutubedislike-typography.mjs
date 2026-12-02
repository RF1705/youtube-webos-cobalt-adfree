const LIKE_BUTTON_SELECTOR = '[idomkey="like-button"]';
const LABEL_SELECTOR = 'yt-formatted-string';

function parsePositiveCssNumber(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number.parseFloat(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? trimmed : null;
}

export function findLikeLabel(dislikeButton, doc = typeof document !== 'undefined' ? document : null) {
    const container = dislikeButton?.parentElement;
    const likeButton =
        container?.querySelector?.(LIKE_BUTTON_SELECTOR) ||
        doc?.querySelector?.(LIKE_BUTTON_SELECTOR) ||
        null;

    return likeButton?.querySelector?.(LABEL_SELECTOR) || null;
}

export function readLabelTypography(
    label,
    getComputedStyleFn = typeof window !== 'undefined' ? window.getComputedStyle : null
) {
    if (!label || typeof getComputedStyleFn !== 'function') return null;

    let style;
    try {
        style = getComputedStyleFn(label);
    } catch (err) {
        return null;
    }

    if (!style) return null;

    const fontSize = parsePositiveCssNumber(style.fontSize);
    if (!fontSize) return null;

    const rawLineHeight = typeof style.lineHeight === 'string' ? style.lineHeight.trim() : '';
    const lineHeight =
        rawLineHeight === 'normal' ? 'normal' : parsePositiveCssNumber(rawLineHeight) || '';
    const fontWeight = typeof style.fontWeight === 'string' ? style.fontWeight.trim() : '';
    const letterSpacing =
        typeof style.letterSpacing === 'string' ? style.letterSpacing.trim() : '';

    return {
        fontSize,
        lineHeight,
        fontWeight,
        letterSpacing
    };
}

export function resolveDislikeCountTypography({
    dislikeButton,
    dislikeLabel,
    cachedTypography = null,
    doc = typeof document !== 'undefined' ? document : null,
    getComputedStyleFn = typeof window !== 'undefined' ? window.getComputedStyle : null
} = {}) {
    const likeLabel = findLikeLabel(dislikeButton, doc);
    return (
        readLabelTypography(likeLabel, getComputedStyleFn) ||
        readLabelTypography(dislikeLabel, getComputedStyleFn) ||
        cachedTypography ||
        null
    );
}

export function applyLabelTypography(countSpan, typography) {
    if (!countSpan?.style || !typography) return;

    if (typography.fontSize && countSpan.style.fontSize !== typography.fontSize) {
        countSpan.style.fontSize = typography.fontSize;
    }
    if (typography.lineHeight && countSpan.style.lineHeight !== typography.lineHeight) {
        countSpan.style.lineHeight = typography.lineHeight;
    }
    if (typography.fontWeight && countSpan.style.fontWeight !== typography.fontWeight) {
        countSpan.style.fontWeight = typography.fontWeight;
    }
    if (typography.letterSpacing && countSpan.style.letterSpacing !== typography.letterSpacing) {
        countSpan.style.letterSpacing = typography.letterSpacing;
    }
}
