// lib/email-content.js — Render article body for email.
// Mirrors index.html's formatArticleHTML() logic but uses inline styles so
// Gmail/Outlook/Apple Mail render it faithfully (email clients strip <style>).

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Inline-style fragments — kept short for readability where used inline
const S = {
  h1:    'margin:24px 0 8px;font-family:Georgia,serif;font-size:22px;line-height:1.3;color:#1e2d40;font-weight:700;',
  h1Sub: 'margin:0 0 18px;font-family:Georgia,serif;font-size:16px;line-height:1.4;color:#006868;font-weight:600;font-style:italic;',
  h2:    'margin:22px 0 8px;font-family:Arial,sans-serif;font-size:14px;line-height:1.4;color:#1e2d40;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;border-bottom:1px solid #dde3ea;padding-bottom:4px;',
  meta:  'margin:0 0 4px;font-family:Arial,sans-serif;font-size:12px;color:#6b7a8d;font-style:italic;',
  p:     'margin:0 0 12px;font-family:Georgia,serif;font-size:14px;line-height:1.75;color:#333;',
  ul:    'margin:0 0 12px 22px;padding:0;font-family:Georgia,serif;font-size:14px;line-height:1.7;color:#333;',
  li:    'margin:0 0 4px;',
  hr:    'border:none;border-top:1px solid #dde3ea;margin:18px 0;',
  hero:  'width:100%;max-width:100%;height:auto;display:block;border-radius:6px;margin:0 0 18px;border:1px solid #dde3ea;',
  metaBox: 'margin:0 0 18px;padding-bottom:12px;border-bottom:1px solid #dde3ea;font-family:Arial,sans-serif;font-size:12px;color:#6b7a8d;font-style:italic;line-height:1.7;',
};

const SECTION_HEADER_RE = /^(\*{0,2})(Background|Study Design|Patient Population|Key Findings|Discussion|Safety|Authors|Reference|Clinical Relevance|Conclusions|Disclaimer|Industry|Op-Ed|White Paper|Infographic|Introduction|Methods|Results|Summary|What\b|When\b)/i;

// Headings that re-open the meta-block treatment (merged authors/journal/DOI
// box) or flag the list immediately following them for boxed styling —
// mirrors index.html's formatArticleHTML() / api/publish's markdownToWpHtml().
const META_REOPEN_RE = /^article information$/i;
const LIST_STYLE_MAP = {
  'study at a glance': 'list-style:none;margin:0 0 16px;padding:14px 18px;background:#fafbfc;border:1px solid #e2e6ec;border-radius:6px;font-family:Georgia,serif;font-size:14px;line-height:1.7;color:#333;',
  'key takeaways':     'margin:0 0 16px;padding:12px 16px 12px 32px;background:rgba(0,104,104,0.06);border-left:3px solid #006868;border-radius:0 6px 6px 0;font-family:Georgia,serif;font-size:14px;line-height:1.7;color:#333;',
};

// Inline transforms applied to paragraph text (bold/italic/links)
function inlineTransforms(text) {
  return escHtml(text)
    // Markdown links [text](url) — keep simple, no nested brackets
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" style="color:#006868;text-decoration:underline;">$1</a>')
    // Bold **x**
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    // Italic *x* (avoid touching ** sequences — handled above)
    .replace(/(?<!\w)\*([^*]+?)\*(?!\w)/g, '<em>$1</em>');
}

// Convert article markdown body → inline-styled HTML for email.
// Mirrors index.html's logic: first non-empty line = title (h1), the optional
// "# Subtitle" follows the title, then "## Section" → h2, plain lines → p,
// "- bullet" → ul/li, "---" → hr.
function renderBodyHtml(body) {
  const lines = (body || '').split('\n');
  let html = '';
  let titleDone = false, subtitleDone = false, inMeta = false, inList = false;
  let metaBuffer = [];         // lines collected while inMeta is true — flushed as one box
  let pendingListStyle = null; // inline style for the *next* <ul> opened

  const closeList = () => { if (inList) { html += '</ul>'; inList = false; } };
  const flushMeta = () => {
    if (metaBuffer.length) html += `<div style="${S.metaBox}">${metaBuffer.join('<br>')}</div>`;
    metaBuffer = [];
  };

  // Applies the re-open/list-style side effects for a heading's plain text —
  // mirrors index.html's formatArticleHTML() / api/publish's markdownToWpHtml()
  // so "Article information" / "Study at a glance" / "Key takeaways" render
  // consistently across the in-app view, the published post, and this email.
  const applyHeadingEffects = (headingText) => {
    flushMeta();
    const key = headingText.trim().toLowerCase();
    inMeta = META_REOPEN_RE.test(key);
    pendingListStyle = LIST_STYLE_MAP[key] || null;
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) { closeList(); continue; }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
      closeList();
      flushMeta();
      html += `<hr style="${S.hr}"/>`;
      continue;
    }

    // List items
    if (/^[-*]\s+/.test(trimmed)) {
      if (!inList) {
        html += pendingListStyle ? `<ul style="${pendingListStyle}">` : `<ul style="${S.ul}">`;
        pendingListStyle = null;
        inList = true;
      }
      html += `<li style="${S.li}">${inlineTransforms(trimmed.replace(/^[-*]\s+/, ''))}</li>`;
      continue;
    }
    closeList();

    // Strip a single pair of wrapping ** for heading detection
    const stripped = trimmed.replace(/^\*\*(.+?)\*\*$/, '$1').trim();

    // First literal "# " line → article title. Prompts that don't emit one
    // (the title is a separate field, shown above this block by the caller)
    // simply never hit this branch — titleDone stays false and the body's
    // first line falls through to normal heading/meta/paragraph handling
    // below, instead of being mis-labelled as the title.
    if (!titleDone && trimmed.startsWith('# ')) {
      html += `<h1 style="${S.h1}">${inlineTransforms(trimmed.slice(2).replace(/\*\*/g, ''))}</h1>`;
      titleDone = true; inMeta = true;
      continue;
    }

    // Meta block (author/journal/DOI lines between title and first section,
    // or re-opened by an "Article information" heading below) — buffered and
    // flushed as one box rather than one <div> per line. Only a genuine
    // *whole-line* bold header (e.g. "**Authors**") or a "## "/"### " line
    // ends the block — SECTION_HEADER_RE matches on prefix only, so testing
    // it against the raw line would false-trigger on "**Authors:** Jane Doe"
    // (an Article-information label, not a header) since "Authors" is itself
    // a recognised header keyword.
    if (inMeta) {
      const metaBoldMatch = trimmed.match(/^\*\*(.+?)\*\*$/);
      const looksLikeHeader = (metaBoldMatch && SECTION_HEADER_RE.test(metaBoldMatch[1]))
        || trimmed.startsWith('## ') || trimmed.startsWith('### ');
      if (looksLikeHeader) {
        inMeta = false;
      } else if (!trimmed.startsWith('#')) {
        metaBuffer.push(inlineTransforms(stripped));
        continue;
      }
    }

    // Headings
    if (trimmed.startsWith('### ')) {
      const txt = trimmed.slice(4).replace(/\*\*/g, '');
      applyHeadingEffects(txt);
      html += `<h2 style="${S.h2}">${inlineTransforms(txt)}</h2>`;
      continue;
    }
    if (trimmed.startsWith('## ')) {
      const txt = trimmed.slice(3).replace(/\*\*/g, '');
      applyHeadingEffects(txt);
      html += `<h2 style="${S.h2}">${inlineTransforms(txt)}</h2>`;
      continue;
    }
    if (trimmed.startsWith('# ')) {
      const txt = inlineTransforms(trimmed.slice(2).replace(/\*\*/g, ''));
      if (!subtitleDone) { subtitleDone = true; html += `<p style="${S.h1Sub}">${txt}</p>`; continue; }
      html += `<h2 style="${S.h2}">${txt}</h2>`; continue;
    }

    // Bold-only line matching a section name → h2
    const boldMatch = trimmed.match(/^\*\*(.+?)\*\*$/);
    if (boldMatch && SECTION_HEADER_RE.test(boldMatch[1])) {
      applyHeadingEffects(boldMatch[1]);
      html += `<h2 style="${S.h2}">${inlineTransforms(boldMatch[1])}</h2>`;
      continue;
    }

    // Regular paragraph
    html += `<p style="${S.p}">${inlineTransforms(trimmed)}</p>`;
  }
  closeList();
  flushMeta();
  return html;
}

/**
 * Render the article's "full content" block for a review email.
 * Includes the hero image (if any) above the rendered markdown body.
 *
 * Returns an HTML fragment ready to be embedded inside an email template.
 */
export function renderArticleEmailContent(opts = {}) {
  return renderArticleEmailParts(opts, { inlineHeroAsCid: false }).html;
}

export const HERO_CID = 'hero-image';
const MAX_HERO_BASE64 = 10 * 1024 * 1024; // 10 MB of base64 text
const DATA_IMAGE_RE = /^data:image\/(jpeg|jpg|png|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/i;

// Mail clients (Gmail, Outlook) strip data: URIs, so an email must carry an
// uploaded or AI-generated hero as a CID attachment instead. Returns null for
// anything that is not a well-formed raster data: URI; never throws.
function heroAttachmentFromDataUri(url) {
  if (typeof url !== 'string') return null;
  const m = DATA_IMAGE_RE.exec(url.trim());
  if (!m) return null;
  const content = m[2].replace(/\s+/g, '');
  if (!content) return null;
  // Well-formed base64 only (length multiple of 4, padding only at the end), and a cap so
  // one huge hero cannot push each message past Resend's 40 MB limit.
  if (content.length % 4 !== 0 || /=[^=]/.test(content) || content.length > MAX_HERO_BASE64) return null;
  const sub = m[1].toLowerCase() === 'jpg' ? 'jpeg' : m[1].toLowerCase();
  return {
    filename: `hero.${sub === 'jpeg' ? 'jpg' : sub}`,
    content,                       // base64 string, as Resend expects
    content_type: `image/${sub}`,
    content_id: HERO_CID,
  };
}

/**
 * Same block as renderArticleEmailContent, plus the attachments the html needs.
 * With inlineHeroAsCid (default true), a data: URI hero becomes
 * <img src="cid:hero-image"> and one entry in `attachments` (pass it to Resend).
 * A malformed data: URI drops the image. http(s) URLs are kept as they are.
 * Returns { html, attachments }.
 */
export function renderArticleEmailParts({ title, body, excerpt, heroImageUrl, category } = {}, { inlineHeroAsCid = true } = {}) {
  const attachments = [];
  let heroSrc = typeof heroImageUrl === 'string' ? heroImageUrl.trim() : '';
  if (inlineHeroAsCid && /^data:/i.test(heroSrc)) {
    const att = heroAttachmentFromDataUri(heroSrc);
    if (att) { attachments.push(att); heroSrc = `cid:${HERO_CID}`; }
    else heroSrc = '';
  }

  const sourceText = (body || excerpt || '').trim();
  if (!sourceText && !heroSrc) return { html: '', attachments };

  const heroBlock = heroSrc
    ? `<img src="${escHtml(heroSrc)}" alt="${escHtml(title || 'Article hero image')}" style="${S.hero}"/>`
    : '';
  const renderedBody = sourceText ? renderBodyHtml(sourceText) : '';

  // Wrap in a soft card so it visually sits as "the article" inside the email shell
  const html = `
    <div style="margin:0 0 24px;background:#fafbfc;border:1px solid #dde3ea;border-radius:8px;padding:20px 22px;">
      <p style="font-size:11px;color:#6b7a8d;text-transform:uppercase;letter-spacing:1px;margin:0 0 12px;font-family:Arial,sans-serif;">Full Article${category ? ` &middot; ${escHtml(category)}` : ''}</p>
      ${heroBlock}
      ${renderedBody}
    </div>`;
  return { html, attachments };
}
