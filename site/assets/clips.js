/* Clips play as you scroll, like a book whose pictures move: the one nearest
   the middle of the screen plays, muted and looping, and the others wait.
   The file beside a clip changes at the moment the real file did.
   Each clip has a dark and a light version, and the same pair filmed on a
   phone for small screens; the one that is shown plays, and only that one and
   its picture are fetched.
   Pause stops a clip for good until its button is pressed again. For someone
   whose system asks for less motion nothing starts by itself. No library, no
   network calls beyond the clips. */
(function () {
  var calm = matchMedia("(prefers-reduced-motion: reduce)").matches, queued = false;
  var clips = [].map.call(document.querySelectorAll(".clip"), function (el) {
    var button = el.querySelector("button"), label = button.querySelector("span");
    var videos = [].slice.call(el.querySelectorAll("video"));
    var box = el.closest(".feature, .split"), lines = box ? [].slice.call(box.querySelectorAll(".file [data-in], .file [data-out]")) : [];
    var c = { stopped: calm }, day = el.closest(".day");
    if (day && !calm) day.classList.add("fades");
    // the file as it was t seconds in: a removed line is struck through for a moment, then gone
    function file(t) {
      lines.forEach(function (l) {
        var quiet = "quiet" in l.dataset, from = +(l.dataset.in || 0), to = +(l.dataset.out || Infinity);
        l.hidden = t < from || t >= to + (quiet ? 0 : 1.2);
        l.classList.toggle("gone", !quiet && t >= to);
        l.classList.toggle("new", !quiet && from > 0 && t >= from && t < to);
      });
    }
    if (!calm) file(0);
    function small(v) { return v.classList.contains("phone"); }
    function shown() { return videos.filter(function (v) { return v.offsetParent; })[0] || videos[0]; }
    function state(playing) { el.classList.toggle("playing", playing); label.textContent = playing ? "Pause" : "Play"; }
    // how far the clip's middle is from the screen's, or null when it is mostly out of view
    c.distance = function () {
      var r = shown().getBoundingClientRect(), h = innerHeight;
      var seen = Math.min(r.bottom, h) - Math.max(r.top, 0);
      if (seen < Math.min(r.height, h) * 0.5) return null;
      return Math.abs((r.top + r.bottom) / 2 - h / 2);
    };
    // in "A day" only the clip you have reached is visible, and it starts from its beginning
    c.here = function (yes) {
      if (yes && day && !c.stopped && !el.classList.contains("here") && shown().readyState) shown().currentTime = 0;
      el.classList.toggle("here", yes);
    };
    c.near = function () { var r = el.getBoundingClientRect(); return r.top < innerHeight * 2 && r.bottom > -innerHeight; };
    c.picture = function () { var v = shown(); if (!v.poster) v.poster = v.dataset.poster; };
    c.load = function () { c.picture(); var v = shown(); if (v.preload !== "auto") v.preload = "auto"; };
    c.play = function () { var v = shown(); if (v.paused) v.play().catch(function (e) { state(false); if (e.name === "NotAllowedError") file(1e9); }); };
    c.pause = function () { videos.forEach(function (v) { if (!v.paused) v.pause(); }); };
    c.sync = function () { // the theme changed: carry on from the same moment in the other version
      // (a phone clip has its own timing, so a turned phone starts that one afresh)
      var v = shown(), was = videos.filter(function (o) { return o !== v && !o.paused; })[0];
      if (!was) return;
      var at = small(was) === small(v) ? was.currentTime : 0;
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
      v.addEventListener("timeupdate", function () { if (v === shown()) file(v.currentTime); });
    });
    return c;
  });
  function look() {
    queued = false;
    var best = null, least = Infinity;
    clips.forEach(function (c) {
      var d = c.distance();
      if (d !== null && d < least) { least = d; best = c; }
      if (c.near()) { if (calm) c.picture(); else c.load(); }
    });
    clips.forEach(function (c) { c.here(c === best); if (c !== best) c.pause(); });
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
  matchMedia("(max-width: 600px)").addEventListener("change", sync);
})();
