/* Clips play as you scroll, like a book whose pictures move: the one nearest
   the middle of the screen plays, muted and looping, and the others wait.
   Each clip has a dark and a light version; the one matching the page plays.
   Pause stops a clip for good until its button is pressed again. For someone
   whose system asks for less motion nothing starts by itself. No library, no
   network calls beyond the clips. */
(function () {
  var calm = matchMedia("(prefers-reduced-motion: reduce)").matches, queued = false;
  var clips = [].map.call(document.querySelectorAll(".clip"), function (el) {
    var button = el.querySelector("button"), label = button.querySelector("span");
    var videos = [].slice.call(el.querySelectorAll("video"));
    var steps = [].slice.call(document.querySelectorAll('[data-clip="' + el.id + '"] [data-at]'));
    var c = { stopped: calm };
    function shown() { return videos.filter(function (v) { return v.offsetParent; })[0] || videos[0]; }
    function state(playing) { el.classList.toggle("playing", playing); label.textContent = playing ? "Pause" : "Play"; }
    // how far the clip's middle is from the screen's, or null when it is mostly out of view
    c.distance = function () {
      var r = shown().getBoundingClientRect(), h = innerHeight;
      var seen = Math.min(r.bottom, h) - Math.max(r.top, 0);
      if (seen < Math.min(r.height, h) * 0.5) return null;
      return Math.abs((r.top + r.bottom) / 2 - h / 2);
    };
    c.near = function () { var r = el.getBoundingClientRect(); return r.top < innerHeight * 2 && r.bottom > -innerHeight; };
    c.load = function () { var v = shown(); if (v.preload !== "auto") v.preload = "auto"; };
    c.play = function () { var v = shown(); if (v.paused) v.play().catch(function () { state(false); }); };
    c.pause = function () { videos.forEach(function (v) { if (!v.paused) v.pause(); }); };
    c.sync = function () { // the theme changed: carry on from the same moment in the other version
      var v = shown(), was = videos.filter(function (o) { return o !== v && !o.paused; })[0];
      if (!was) return;
      var at = was.currentTime;
      was.pause();
      if (v.readyState) v.currentTime = at;
      else v.addEventListener("loadedmetadata", function () { v.currentTime = at; }, { once: true });
      c.play();
    };
    button.addEventListener("click", function () {
      if (!shown().paused) { c.stopped = true; c.pause(); return; }
      c.stopped = false;
      clips.forEach(function (o) { if (o !== c) o.pause(); });
      c.play();
    });
    videos.forEach(function (v) {
      v.addEventListener("play", function () { state(true); });
      v.addEventListener("pause", function () { if (v === shown()) state(false); });
      if (steps.length) v.addEventListener("timeupdate", function () {
        if (v !== shown()) return;
        var now = null;
        steps.forEach(function (s) { if (v.currentTime >= +s.dataset.at) now = s; });
        steps.forEach(function (s) { s.classList.toggle("now", s === now); });
      });
    });
    return c;
  });
  function look() {
    queued = false;
    var best = null, least = Infinity;
    clips.forEach(function (c) {
      var d = c.distance();
      if (d !== null && d < least) { least = d; best = c; }
      if (!calm && c.near()) c.load();
    });
    clips.forEach(function (c) { if (c !== best) c.pause(); });
    if (best && !best.stopped) best.play();
  }
  function soon() { if (!queued) { queued = true; requestAnimationFrame(look); } }
  addEventListener("scroll", soon, { passive: true });
  addEventListener("resize", soon);
  addEventListener("load", soon);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) soon(); });
  look();

  var tab = document.querySelector(".tabs .active");
  if (tab) tab.parentNode.scrollLeft = tab.offsetLeft - 24;
  function sync() { clips.forEach(function (c) { c.sync(); }); }
  new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", sync);
})();
