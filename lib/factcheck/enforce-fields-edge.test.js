import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFactCheck, reportMatchesItem } from './enforce.js';
import { checkedItem } from './fixtures/enforce-helpers.js';

// Item fields that the checks READ but that the report does not cover. The report stores a hash of
// the body and the title, and of the hero address. It stores nothing about the category. The text
// checks read the category (lib/factcheck/gate.js builds the article with it, and
// lib/factcheck/numbers.js applies the "clinical review has a number" rule only to
// 'clinical-reviews'). The hero check reads the category too (heroRulesFor in hero.js).

const GASTRO = { id: 'c2', title: 'Living with colitis', body: 'Diet and sleep matter for people with colitis.', category: 'gastro-living', heroImageUrl: null };

describe('item fields the checks read but the report does not cover', () => {
  // The excerpt goes to WordPress with the article, so a change after the check makes the report old.
  it('control: an item whose excerpt is the same as at check time is accepted', () => {
    assert.equal(reportMatchesItem(checkedItem({ ...GASTRO, excerpt: 'The excerpt' })).ok, true);
    assert.equal(reportMatchesItem(checkedItem(GASTRO)).ok, true);
  });

  it('refuses when the excerpt changes after a pass, because the excerpt is published', () => {
    const changed = { ...checkedItem({ ...GASTRO, excerpt: 'The excerpt' }), excerpt: 'Changed excerpt' };
    assert.equal(reportMatchesItem(changed).reason, 'excerpt_changed');
    const added = { ...checkedItem(GASTRO), excerpt: 'An excerpt that was not there' };
    assert.equal(reportMatchesItem(added).reason, 'excerpt_changed');
    const wrongType = { ...checkedItem({ ...GASTRO, excerpt: '12345' }), excerpt: 12345 };
    assert.equal(reportMatchesItem(wrongType).reason, 'excerpt_changed');
  });

  it('refuses a report that has no excerpt hash', () => {
    const item = checkedItem(GASTRO);
    delete item.factCheck.excerptHash;
    assert.equal(reportMatchesItem(item).reason, 'excerpt_hash_missing');
  });

  it('refuses when the category changes after a pass, because the category decides which checks run', () => {
    // A 'gastro-living' article with no number is not failed by the "clinical review has a number"
    // rule. The same article in 'clinical-reviews' is. The report must not be accepted for the new category.
    const item = { ...checkedItem(GASTRO), category: 'clinical-reviews' };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).ok, false);
  });
});
