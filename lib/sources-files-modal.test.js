// The sources-files modal in index.html: the "Re-process selected" button is left out when the rule is
// archived. index.html has no module exports and this function has no marker block, so the test cuts
// openSourcesFilesModal out of the page (from its declaration up to renderSourcesFilesBody) and runs it
// with a small fake document. The modal writes its markup before its first await, so the test reads the
// button without waiting for the file list, which is never loaded here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');

const BEGIN = 'async function openSourcesFilesModal(';
const END = 'function renderSourcesFilesBody(';

function loadModal(doc) {
  const a = html.indexOf(BEGIN);
  const b = html.indexOf(END);
  assert.ok(a >= 0 && b > a, 'openSourcesFilesModal not found in index.html');
  const src = html.slice(a, b);
  const escHtml = s => String(s);
  // The file-list request never settles, so the test reads only the markup written before it.
  const apiFetch = () => new Promise(() => {});
  return new Function('document', 'apiFetch', 'escHtml', `${src}
    return openSourcesFilesModal;`)(doc, apiFetch, escHtml);
}

function fakeDocument() {
  const doc = { appended: [] };
  doc.getElementById = () => null;
  doc.createElement = () => ({ style: {}, innerHTML: '', id: '', addEventListener() {}, remove() {} });
  doc.body = { appendChild(el) { doc.appended.push(el); return el; } };
  return doc;
}

test('an archived rule gets no Re-process selected button, and the modal still has its Close button', () => {
  // Arrange
  const doc = fakeDocument();
  const open = loadModal(doc);

  // Act
  open('rule_x', 'Rule X', true);

  // Assert
  assert.equal(doc.appended.length, 1);
  const markup = doc.appended[0].innerHTML;
  assert.ok(markup.includes('>Close</button>'), 'the modal did not render, so the absent button proves nothing');
  assert.equal(markup.includes('sourcesFilesRunBtn'), false);
  assert.equal(markup.includes('Re-process selected'), false);
});

test('a rule that is not archived keeps the Re-process selected button', () => {
  // Arrange
  const doc = fakeDocument();
  const open = loadModal(doc);

  // Act
  open('rule_x', 'Rule X', false);

  // Assert
  const markup = doc.appended[0].innerHTML;
  assert.ok(markup.includes('id="sourcesFilesRunBtn"'));
  assert.ok(markup.includes('Re-process selected'));
});

test('a call with no archived argument keeps the Re-process selected button', () => {
  // Arrange
  const doc = fakeDocument();
  const open = loadModal(doc);

  // Act
  open('rule_x', 'Rule X');

  // Assert
  assert.ok(doc.appended[0].innerHTML.includes('id="sourcesFilesRunBtn"'));
});
