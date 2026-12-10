import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { entriesText, entryText } from '../src/services/share-text.ts';

describe('text shared off the phone', function shareTextSuite() {
  it('is the title alone when that is all there is', function titleOnly() {
    assert.equal(
      entryText({ title: 'Call the dentist', body: null, url: null }),
      'Call the dentist',
    );
  });

  it('keeps a note body line for line under its title', function withBody() {
    const note = { title: 'Thesis', body: 'Check the filter\nRerun with GPS gaps', url: null };
    assert.equal(entryText(note), 'Thesis\nCheck the filter\nRerun with GPS gaps');
  });

  it('ends with the link when there is one', function withUrl() {
    const reading = { title: 'SICP', body: null, url: 'https://example.org/sicp' };
    assert.equal(entryText(reading), 'SICP\nhttps://example.org/sicp');
  });

  it('drops an empty body rather than leaving a blank line', function blankBody() {
    assert.equal(entryText({ title: 'A', body: '   ', url: null }), 'A');
  });

  it('puts a blank line between entries', function several() {
    const text = entriesText([
      { title: 'First', body: 'one\ntwo', url: null },
      { title: 'Second', body: null, url: null },
    ]);
    assert.equal(text, 'First\none\ntwo\n\nSecond');
  });
});
