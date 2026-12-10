/*
 * English / Chinese switch for target-bench.github.io.
 *
 * Both languages are written in the HTML: elements with class "l-en" or "l-zh" are shown or hidden
 * by static/css/lang.css from the class "lang-zh" on <html>. This file only picks the language
 * (the visitor's saved choice, else the browser's first language), sets that class before the page
 * is painted (it is loaded in <head>), swaps a few attributes (data-zh-attr) and option texts
 * (data-zh-text), and adds the switch button in the top-right corner. No text is parsed as HTML.
 *
 * Other scripts read the language with TBLang.get() / TBLang.t(en, zh) and re-render on
 * TBLang.onChange(fn).
 */
(function () {
    'use strict';

    var KEY = 'tb-lang';
    var root = document.documentElement;
    var listeners = [];
    var button = null;

    function stored() {
        try {
            var value = window.localStorage.getItem(KEY);
            return value === 'zh' || value === 'en' ? value : null;
        } catch (e) {
            return null;
        }
    }

    function fromBrowser() {
        var list = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ''];
        return /^zh\b/i.test(String(list[0] || '')) ? 'zh' : 'en';
    }

    var current = stored() || fromBrowser();

    function swapAttributes(lang) {
        var nodes = document.querySelectorAll('[data-zh-attr]');
        for (var i = 0; i < nodes.length; i += 1) {
            var el = nodes[i];
            var names = el.getAttribute('data-zh-attr').split(/\s+/);
            for (var j = 0; j < names.length; j += 1) {
                var name = names[j];
                if (!name) continue;
                if (!el.hasAttribute('data-en-' + name)) el.setAttribute('data-en-' + name, el.getAttribute(name) || '');
                var value = el.getAttribute((lang === 'zh' ? 'data-zh-' : 'data-en-') + name);
                if (value !== null) el.setAttribute(name, value);
            }
        }
        var texts = document.querySelectorAll('[data-zh-text]');
        for (var k = 0; k < texts.length; k += 1) {
            var node = texts[k];
            if (!node.hasAttribute('data-en-text')) node.setAttribute('data-en-text', node.textContent);
            node.textContent = node.getAttribute(lang === 'zh' ? 'data-zh-text' : 'data-en-text');
        }
    }

    function updateButton() {
        if (!button) return;
        button.children[0].classList.toggle('is-active', current === 'en');
        button.children[1].classList.toggle('is-active', current === 'zh');
        button.setAttribute('aria-label', current === 'zh' ? 'Switch to English' : '切换到中文');
        button.title = current === 'zh' ? 'Switch to English' : '切换到中文';
    }

    function apply(lang) {
        current = lang === 'zh' ? 'zh' : 'en';
        root.classList.toggle('lang-zh', current === 'zh');
        root.lang = current === 'zh' ? 'zh-CN' : 'en';
        var title = root.getAttribute(current === 'zh' ? 'data-title-zh' : 'data-title-en');
        if (title) document.title = title;
        if (document.readyState !== 'loading') {
            swapAttributes(current);
            updateButton();
        }
    }

    function set(lang) {
        try {
            window.localStorage.setItem(KEY, lang);
        } catch (e) {
            /* private mode: the choice holds for this page only */
        }
        apply(lang);
        for (var i = 0; i < listeners.length; i += 1) {
            try {
                listeners[i](current);
            } catch (e) {
                if (window.console) console.error(e);
            }
        }
    }

    window.TBLang = {
        get: function () { return current; },
        set: set,
        t: function (en, zh) { return current === 'zh' ? zh : en; },
        onChange: function (fn) { listeners.push(fn); },
    };

    apply(current);

    document.addEventListener('DOMContentLoaded', function () {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'lang-toggle';
        var en = document.createElement('span');
        en.textContent = 'EN';
        var zh = document.createElement('span');
        zh.textContent = '中文';
        button.append(en, zh);
        button.addEventListener('click', function () { set(current === 'zh' ? 'en' : 'zh'); });
        document.body.append(button);
        apply(current);
    });
}());
