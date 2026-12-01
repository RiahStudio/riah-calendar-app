/* Riah Mixpanel client — no SDK. Project token is meant to ship in the app. */
(function (root) {
  var TOKEN = ""; // add your own Mixpanel project token; analytics stay off while empty
  var ENDPOINT = "https://api.mixpanel.com/track";
  var STORAGE_KEY = "riah.mixpanel.distinct";
  var appId = "";
  var distinctId = "";
  var opened = false;

  function rid() {
    try {
      if (root.crypto && typeof root.crypto.randomUUID === "function") {
        return root.crypto.randomUUID();
      }
    } catch (e) {}
    var s = "anon-";
    for (var i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
    return s;
  }

  function getDistinct() {
    try {
      var id = root.localStorage.getItem(STORAGE_KEY);
      if (id) return id;
      id = rid();
      root.localStorage.setItem(STORAGE_KEY, id);
      return id;
    } catch (e) {
      return rid();
    }
  }

  function pixel(events) {
    try {
      var json = JSON.stringify(events);
      var b64 = root.btoa(unescape(encodeURIComponent(json)));
      var img = new Image();
      img.src = ENDPOINT + "?data=" + encodeURIComponent(b64) + "&ip=0";
    } catch (e) {}
  }

  function send(events) {
    try {
      root.fetch(ENDPOINT, {
        method: "POST",
        headers: { accept: "text/plain", "content-type": "application/json" },
        body: JSON.stringify(events),
        keepalive: true
      }).catch(function () { pixel(events); });
    } catch (e) {
      pixel(events);
    }
  }

  function track(event, props) {
    if (!TOKEN || !appId || !event) return;
    var properties = {
      token: TOKEN,
      distinct_id: distinctId,
      time: Math.floor(Date.now() / 1000),
      app: appId,
      ip: 0
    };
    if (props) {
      for (var k in props) {
        if (Object.prototype.hasOwnProperty.call(props, k) && props[k] !== undefined) {
          properties[k] = props[k];
        }
      }
    }
    send([{ event: event, properties: properties }]);
  }

  var api = {
    init: function (id) {
      if (!id) return;
      appId = String(id);
      distinctId = getDistinct();
      if (!opened) {
        opened = true;
        track("App Opened");
      }
    },
    track: track,
    screen: function (name) {
      if (!name) return;
      track("Screen Viewed", { screen: String(name) });
    },
    identify: function (id) {
      if (id) distinctId = String(id);
    }
  };

  root.RiahMixpanel = api;

  var script = root.document && root.document.currentScript;
  var bootApp = script && script.getAttribute("data-app");
  if (bootApp) api.init(bootApp);
})(typeof window !== "undefined" ? window : this);
