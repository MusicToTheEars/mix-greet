/* Clerk email-code sign-in, checked server-side. The one Clerk loader on the
 * site.
 *
 * Used by admin.html, crm.html, partnerships.html and checkin.html (the back
 * office, allowlist ADMIN_EMAILS, checked at /api/admin/whoami) and by
 * brand-interest.html (outside brand partners, allowlist = the brandPartners
 * table staff manage on /partnerships plus ADMIN_EMAILS, checked at
 * /api/brand/whoami via the `whoamiPath` option).
 *
 * How it fits together:
 *   1. Clerk JS (pinned exact version, from the CDN) signs the operator in
 *      with a code sent to their email. No passwords, no social logins, and
 *      sign-up is invite-only on the Clerk side.
 *   2. Every API call carries the Clerk session JWT (template "convex") as
 *      `Authorization: Bearer ...`.
 *   3. Convex verifies that JWT and checks the email against ADMIN_EMAILS
 *      (convex/auth.ts). That server check is the real gate; this file only
 *      decides what to put on screen.
 *
 * The publishable key is public by design. At the production cut-over it is
 * swapped for the production instance's pk_live_ key (needs a custom domain).
 */
(function () {
  'use strict';

  var CLERK_PUBLISHABLE_KEY = 'pk_live_Y2xlcmsubWl4YW5kZ3JlZXQuY29tJA';
  // Exact versions, never a floating major: a CDN publish must not change the
  // sign-in on a page nobody redeployed.
  var CLERK_JS_SRC = 'https://cdn.jsdelivr.net/npm/@clerk/clerk-js@6.50.6/dist/clerk.browser.js';
  var CLERK_UI_SRC = 'https://cdn.jsdelivr.net/npm/@clerk/ui@1.48.0/dist/ui.browser.js';
  var JWT_TEMPLATE = 'convex';

  // Site tokens from brand.css, so the Clerk card reads as part of the page.
  var APPEARANCE = {
    variables: {
      colorPrimary: '#EC1C24',
      colorText: '#16161A',
      colorTextSecondary: '#3A3A42',
      colorBackground: '#FFFFFF',
      colorInputBackground: '#FFFFFF',
      colorInputText: '#16161A',
      colorDanger: '#C8151C',
      borderRadius: '8px',
      fontFamily: 'inherit'
    },
    elements: {
      rootBox: { width: '100%' },
      cardBox: { width: '100%', maxWidth: '100%', boxShadow: 'none', border: '1px solid #E5E3DE' },
      formButtonPrimary: { textTransform: 'uppercase', letterSpacing: '.18em', fontWeight: '700' }
    }
  };

  function loadScript(src, attrs) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.crossOrigin = 'anonymous';
      Object.keys(attrs || {}).forEach(function (k) { s.setAttribute(k, attrs[k]); });
      s.onload = resolve;
      s.onerror = function () { reject(new Error('could not load ' + src)); };
      document.head.appendChild(s);
    });
  }

  // Clerk navigates after sign-in and sign-out. A navigation to the page we are
  // already on is dropped (no reload); anything else is followed.
  function stayOnPage(to) {
    try {
      var u = new URL(to, window.location.href);
      if (u.origin === window.location.origin && u.pathname === window.location.pathname) return;
    } catch (_) {}
    window.location.assign(to);
  }

  var clerkReady = null;
  function loadClerk() {
    if (clerkReady) return clerkReady;
    clerkReady = loadScript(CLERK_UI_SRC)
      .then(function () {
        return loadScript(CLERK_JS_SRC, { 'data-clerk-publishable-key': CLERK_PUBLISHABLE_KEY });
      })
      .then(function () {
        var c = window.Clerk;
        if (typeof c === 'function') { c = new c(CLERK_PUBLISHABLE_KEY); window.Clerk = c; }
        return c.load({
          ui: { ClerkUI: window.__internal_ClerkUICtor },
          appearance: APPEARANCE,
          routerPush: stayOnPage,
          routerReplace: stayOnPage
        })
          .then(function () { return c; });
      });
    return clerkReady;
  }

  var cfg = null;        // what the page passed to init()
  var state = 'loading'; // loading | signed-out | denied | admin | error
  var adminEmail = '';
  var role = '';         // what the whoami endpoint said, e.g. "admin" | "partner"
  var mountedIn = null;
  function place() { return (cfg && cfg.place) || 'back office'; }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // Builds the gate's contents once: a slot for Clerk's sign-in, the
  // "not authorized" panel, and a line for errors. A falsy title leaves the
  // heading to the page.
  function buildGate(gate, title, deniedHint) {
    gate.textContent = '';
    if (title) gate.appendChild(el('h2', null, title));
    var slot = el('div', 'mg-signin'); slot.id = 'mg-signin';
    var denied = el('div', 'mg-denied'); denied.id = 'mg-denied'; denied.hidden = true;
    denied.appendChild(el('p', 'msg', 'This account is not authorized.'));
    var who = el('p', 'msg'); who.id = 'mg-denied-who'; denied.appendChild(who);
    if (deniedHint) denied.appendChild(el('p', 'msg', deniedHint));
    var out = el('button', 'btn', 'Sign out'); out.type = 'button'; out.id = 'mg-signout';
    out.addEventListener('click', function () { api.signOut(); });
    denied.appendChild(out);
    var msg = el('p', 'msg err'); msg.id = 'mg-gate-msg'; msg.hidden = true;
    gate.appendChild(slot); gate.appendChild(denied); gate.appendChild(msg);
    return { slot: slot, denied: denied, who: who, msg: msg };
  }

  var ui = null;

  function mountSignIn(node) {
    var c = window.Clerk;
    if (!c || !node) return;
    if (mountedIn === node) return;
    if (mountedIn) { try { c.unmountSignIn(mountedIn); } catch (_) {} }
    // Virtual routing: the sign-in steps never touch the URL, and the redirect
    // after the code is accepted targets this same page, which stayOnPage()
    // below turns into a no-op. The session listener then takes over, so a
    // live door scanner keeps its camera and queue.
    c.mountSignIn(node, {
      appearance: APPEARANCE,
      withSignUp: false,
      routing: 'virtual',
      forceRedirectUrl: window.location.href,
      signUpForceRedirectUrl: window.location.href
    });
    mountedIn = node;
  }
  function unmountSignIn() {
    if (mountedIn && window.Clerk) { try { window.Clerk.unmountSignIn(mountedIn); } catch (_) {} }
    mountedIn = null;
  }

  function show(next, detail) {
    state = next;
    ui.msg.hidden = true;
    ui.denied.hidden = next !== 'denied';
    ui.slot.hidden = next !== 'signed-out';
    if (next === 'signed-out') {
      mountSignIn((cfg.signInSlot && cfg.signInSlot()) || ui.slot);
    } else {
      unmountSignIn();
    }
    if (next === 'denied') ui.who.textContent = detail || '';
    if (next === 'error') { ui.msg.textContent = detail; ui.msg.hidden = false; }
    if (next === 'admin') {
      cfg.gate.hidden = true;
      cfg.onAdmin && cfg.onAdmin(adminEmail);
    } else {
      cfg.gate.hidden = false;
      cfg.onLocked && cfg.onLocked(next);
    }
  }

  // A check that never settles would wedge every later one behind it.
  function withTimeout(p, ms) {
    return Promise.race([p, new Promise(function (_, reject) {
      setTimeout(function () { reject(new Error('timeout')); }, ms);
    })]);
  }

  var checking = null;
  var again = false;
  // Asks the server whether the signed-in Clerk account is an admin. A call
  // that arrives while one is in flight is not dropped: it runs once more after,
  // so a sign-in that lands mid-check is always seen.
  function evaluate() {
    if (checking) { again = true; return checking; }
    // Deferred one tick on purpose: if the body ran synchronously, its finally
    // would clear `checking` before this assignment set it, wedging the gate.
    checking = Promise.resolve().then(async function () {
      try {
        var c = window.Clerk;
        if (!c || !c.user || !c.session) { show('signed-out'); return; }
        // Mid sign-in the session can exist before it is active; the listener
        // fires again when it is, so wait for that rather than ask for a token.
        if (c.session.status && c.session.status !== 'active') return;
        var token = await withTimeout(c.session.getToken({ template: JWT_TEMPLATE }), 15000);
        if (!token) { show('error', 'Could not get a sign-in token. Check the connection and reload.'); return; }
        var r = await withTimeout(fetch(cfg.apiBase + (cfg.whoamiPath || '/api/admin/whoami'), { headers: { authorization: 'Bearer ' + token } }), 15000);
        if (r.ok) {
          var me = await r.json().catch(function () { return {}; });
          adminEmail = me.email || '';
          role = me.role || '';
          if (state !== 'admin') show('admin');
          return;
        }
        var email = (c.user.primaryEmailAddress && c.user.primaryEmailAddress.emailAddress) || '';
        if (r.status === 403) { show('denied', email ? 'Signed in as ' + email + '.' : ''); return; }
        show('error', 'The ' + place() + ' did not accept this sign-in (' + r.status + '). Sign out and try again.');
      } catch (_) {
        show('error', 'Could not reach the ' + place() + '. Try again in a minute.');
      } finally {
        checking = null;
        if (again) { again = false; evaluate(); }
      }
    });
    return checking;
  }

  var api = {
    /* opts: { apiBase, gate, title, onAdmin(email), onLocked(state), signInSlot(),
               whoamiPath   server check, default '/api/admin/whoami'
               place        noun for error copy, default 'back office'
               deniedHint   extra line under "This account is not authorized." }
       title: undefined = 'Team access'; '' or false = no heading. */
    init: function (opts) {
      cfg = opts;
      ui = buildGate(opts.gate, opts.title === undefined ? 'Team access' : opts.title, opts.deniedHint);
      cfg.gate.hidden = false;
      loadClerk()
        .then(function (c) {
          var lastKey = 'init';
          c.addListener(function (res) {
            var key = (res && res.user ? res.user.id : '-') + '|' + (res && res.session ? res.session.id : '-');
            if (key === lastKey) return;
            lastKey = key;
            evaluate();
          });
          return evaluate();
        })
        .catch(function () {
          show('error', 'Could not load the sign-in. Check the connection and reload.');
        });
    },

    /* Request headers for an admin call. Throws an Error with .auth = true when
       there is no signed-in session, and a plain Error when the token cannot be
       fetched (offline), so callers can tell "sign in again" from "no signal". */
    headers: async function (extra) {
      var c = window.Clerk;
      if (!c || !c.session) { var e = new Error('auth'); e.auth = true; throw e; }
      var token = await c.session.getToken({ template: JWT_TEMPLATE });
      if (!token) throw new Error('no token');
      var h = Object.assign({}, extra || {});
      h.authorization = 'Bearer ' + token;
      return h;
    },

    /* Call after any admin response. Returns true when the page should stop
       (the response was a 401 or 403 and the gate is back on screen). */
    handle: function (status) {
      if (status === 401 || status === 403) { evaluate(); return true; }
      return false;
    },

    recheck: function () { return evaluate(); },

    signOut: function () {
      var c = window.Clerk;
      adminEmail = ''; role = '';
      return (c ? c.signOut({ redirectUrl: window.location.href }) : Promise.resolve()).then(function () { show('signed-out'); });
    },

    mountSignInIn: mountSignIn,
    get state() { return state; },
    get email() { return adminEmail; },
    get role() { return role; }
  };

  window.MGAuth = api;
})();
