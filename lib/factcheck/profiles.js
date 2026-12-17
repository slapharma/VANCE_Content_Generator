// lib/factcheck/profiles.js
//
// Check levels. One category maps to one profile. The profile says how strict the gate is.
//
//   strict    every fail blocks, every area must be checked. An article with no source is blocked.
//   standard  a news or opinion piece. It needs no source. With a source, only a conflict with the
//             source (a contradicted claim), a wrong citation and a wrong paper block. The other
//             problems become notes.
//   light     a blog or an infographic. Same as standard, and a hero image that cannot be judged
//             does not block. A hero problem is a note. With no source, the references the article
//             lists are looked up in PubMed (references.js): a wrong one blocks.
//
// FAIL CLOSED. A category that is not in the map, and a missing category, give 'strict'.
// A contradicted claim and a wrong citation fail in EVERY profile.

export const PROFILES = Object.freeze(['strict', 'standard', 'light']);

export const CATEGORY_PROFILES = Object.freeze({
  'clinical-reviews': 'strict',
  'white-papers': 'strict',
  'industry-news': 'standard',
  'op-eds': 'standard',
  'ibd-living': 'light',
  'infographics': 'light',
});

/** The profile for a content category. Anything unknown gives 'strict'. */
export function profileFor(category) {
  if (typeof category !== 'string') return 'strict';
  return Object.hasOwn(CATEGORY_PROFILES, category) ? CATEGORY_PROFILES[category] : 'strict';
}

// The WordPress section a category publishes to. It must equal CATEGORY_SLUG_MAP in
// api/publish/index.js (a test checks this). The publish step lets item.wpCategorySlug and
// item.subCategory pick the section, so the check level must follow them too.
export const CATEGORY_WP_SLUGS = Object.freeze({
  'industry-news': 'content-health-news',
  'clinical-reviews': 'content-clinical-reviews',
  'op-eds': 'gastro-editorials',
  'white-papers': 'content-white-papers',
  'infographics': 'content-infographic',
  'ibd-living': 'content-gastro-living',
});

const RANK = { light: 0, standard: 1, strict: 2 };
const strictest = (a, b) => (RANK[a] >= RANK[b] ? a : b);
const slugify = s => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// Every name that points at a known section: the category id, the WordPress slug and the slug
// without its "content-" or "gastro-" prefix (for example "Health News").
const NAME_TO_CATEGORY = (() => {
  const map = new Map();
  for (const [id, wp] of Object.entries(CATEGORY_WP_SLUGS)) {
    for (const name of [id, wp, wp.replace(/^(content|gastro)-/, '')]) map.set(name, id);
  }
  return map;
})();

/**
 * The profile for a whole content item: the strictest of its category, its WordPress slug
 * override and its sub-category. A slug that is not a known section gives 'strict'
 * (fail closed). A sub-category that names no known section changes nothing.
 */
export function profileForItem(item) {
  let profile = profileFor(item?.category);
  const wp = item?.wpCategorySlug;
  if (wp != null && wp !== '') {
    const owner = typeof wp === 'string' ? NAME_TO_CATEGORY.get(wp) : undefined;
    profile = strictest(profile, owner ? profileFor(owner) : 'strict');
  }
  const sub = item?.subCategory;
  if (sub != null && String(sub).trim() !== '') {
    const owner = NAME_TO_CATEGORY.get(slugify(sub));
    if (owner) profile = strictest(profile, profileFor(owner));
  }
  return profile;
}

/** A stored profile name, or 'strict' when it is missing or not a known name. */
export function normaliseProfile(profile) {
  return PROFILES.includes(profile) ? profile : 'strict';
}

/**
 * Must this area be left out of the "every area is checked" rule?
 * 'not_applicable' always is. A hero that was not checked is left out in the light profile only.
 */
export function isAreaIgnored(profile, area, status) {
  if (status === 'not_applicable') return true;
  return normaliseProfile(profile) === 'light' && area === 'hero' && status === 'not_checked';
}

/**
 * Turn the failures that a profile does not block on into notes. Returns new objects.
 * Kept as fails in every profile: a contradicted claim (claims, defect 2), a wrong citation
 * (citation) and a wrong paper title (title, defect 1).
 *   standard and light: numbers, unsupported claims, study-design wording, overstated title -> note
 *   light only: hero -> note
 */
export function softenChecks(profile, checks) {
  const p = normaliseProfile(profile);
  if (p === 'strict') return checks;
  return checks.map(c => {
    if (!c || c.result !== 'fail') return c;
    const soft =
      c.area === 'numbers'
      || (c.area === 'claims' && c.defect !== 2)
      || (c.area === 'title' && c.defect === 2)
      || (c.area === 'hero' && p === 'light');
    return soft ? { ...c, result: 'note' } : c;
  });
}
