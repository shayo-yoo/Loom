import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHtmlComponent } from './html-template.js';

test('HTML definitions reject malformed contracts before requiring a browser', () => {
    const base = { id: 'html-test', name: 'HTML test', html: '<div></div>' };
    assert.throws(() => registerHtmlComponent('owner', null), /definition must be an object/);
    assert.throws(() => registerHtmlComponent('owner', { ...base, html: 3 }), /html must be a string/);
    assert.throws(() => registerHtmlComponent('owner', { ...base, props: [] }), /props must be an object/);
    for (const events of ['click', ['click', 'click'], [''], [4]]) {
        assert.throws(() => registerHtmlComponent('owner', { ...base, events }), /events must be distinct/);
    }
    assert.throws(() => registerHtmlComponent('owner', { ...base, css: 4 }), /css must be a string/);
    assert.throws(() => registerHtmlComponent('owner', base), /require a browser document/);
});
