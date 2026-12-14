/* Life Style — service worker
   يخلي التطبيق يفتح ويشتغل من غير نت بعد أول تحميل:
   - يخزّن الصفحة وبيانات القرآن والتفسير ومعاني الكلمات
   - يخزّن التلاوات اللي اتسمعت (مع دعم إعادة التشغيل من أي نقطة)
   - يخزّن الخطوط وملفات Firebase */
const VERSION = "ls-offline-v13";
const SHELL = "shell-" + VERSION;
const MEDIA = "media-" + VERSION;
const SHELL_FILES = ["./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png", "./icon-512-maskable.png", "./apple-touch-icon.png", "./favicon-32.png", "./qdata-text.js", "./qdata-words.js", "./qdata-tafsir.js"];
const FONT_CSS = "https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700&family=Noto+Naskh+Arabic:wght@400;600&display=swap";
const FIREBASE = [
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js"
];
const MAX_AUDIO = 40;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const c = await caches.open(SHELL);
    const put = async (u) => { try { const r = await fetch(u, { cache: "reload" }); if (r && (r.ok || r.type === "opaque")) await c.put(u, r); } catch (e) {} };
    await Promise.all(SHELL_FILES.map(put));
    await Promise.all(FIREBASE.map(put));
    // خطوط: نجيب الـ CSS وكل ملفات woff2 اللي جواه
    try {
      const r = await fetch(FONT_CSS, { cache: "reload" });
      if (r && r.ok) {
        const css = await r.clone().text();
        await c.put(FONT_CSS, r);
        const urls = [...css.matchAll(/url\((https:\/\/[^)]+\.woff2)\)/g)].map(m => m[1]);
        await Promise.all(urls.map(put));
      }
    } catch (e) {}
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== SHELL && k !== MEDIA).map(k => caches.delete(k)));
    await self.clients.claim();
    // أي نسخة قديمة فاتحة دلوقتي بتتعملها ريفريش مرة واحدة، فالجديد بيبان فورًا
    try {
      const cs = await self.clients.matchAll({ type: "window" });
      for (const c of cs) { try { await c.navigate(c.url); } catch (e) {} }
    } catch (e) {}
  })());
});

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_FILES = 40;
const MAX_AUDIO_TOTAL = 300 * 1024 * 1024;

async function prune(c) {
  const keys = await c.keys();
  let total = 0; const sizes = [];
  for (const k of keys) {
    const r = await c.match(k);
    const n = r ? (r.headers.get("content-length") ? +r.headers.get("content-length") : (await r.blob()).size) : 0;
    sizes.push([k, n]); total += n;
  }
  let i = 0;
  while ((sizes.length - i > MAX_AUDIO_FILES || total > MAX_AUDIO_TOTAL) && i < sizes.length) {
    total -= sizes[i][1];
    await c.delete(sizes[i][0]);
    i++;
  }
}

async function serveAudio(event) {
  const req = event.request;
  const url = req.url;
  const c = await caches.open(MEDIA);
  const cached = await c.match(url);
  if (cached) {
    const range = req.headers.get("range");
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const buf = await cached.arrayBuffer();
      const start = m ? parseInt(m[1], 10) : 0;
      const end = (m && m[2]) ? Math.min(parseInt(m[2], 10), buf.byteLength - 1) : buf.byteLength - 1;
      if (start >= buf.byteLength) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + buf.byteLength } });
      return new Response(buf.slice(start, end + 1), {
        status: 206,
        statusText: "Partial Content",
        headers: {
          "Content-Type": "audio/mpeg",
          "Content-Range": "bytes " + start + "-" + end + "/" + buf.byteLength,
          "Content-Length": String(end - start + 1),
          "Accept-Ranges": "bytes"
        }
      });
    }
    return cached;
  }
  try {
    const resp = await fetch(req);
    const len = +(resp.headers.get("content-length") || 0);
    // نخزّن الملف كامل لو جاي رد كامل وحجمه معقول
    if (resp.status === 200 && len > 0 && len <= MAX_AUDIO_BYTES) {
      const clone = resp.clone();
      event.waitUntil(c.put(url, clone).then(() => prune(c)).catch(() => {}));
    }
    return resp;
  } catch (e) {
    return new Response("", { status: 504, statusText: "offline" });
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // التلاوات
  if (url.hostname === "cdn.mp3quran.net") {
    event.respondWith(serveAudio(event));
    return;
  }

  // فتح الصفحة: من الشبكة الأول، ولو مفيش نت من الكاش.
  // كده أي نشر جديد بيبان من أول فتحة، والكاش لسه بيخلي التطبيق يفتح أوفلاين.
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      const c = await caches.open(SHELL);
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 4000);
        const resp = await fetch(req, { signal: ctl.signal, cache: "no-store" });
        clearTimeout(timer);
        if (resp && resp.ok) { c.put("./index.html", resp.clone()); return resp; }
        throw new Error("bad response");
      } catch (e) {
        const shell = await c.match("./index.html") || await c.match("./");
        if (shell) return shell;
        return new Response("", { status: 504 });
      }
    })());
    return;
  }

  // نفس الموقع: من الكاش الأول مع تحديث في الخلفية (يفتح من غير نت)
  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const c = await caches.open(SHELL);
      const hit = await c.match(req, { ignoreSearch: req.mode === "navigate" });
      if (hit) {
        if (req.mode === "navigate") { fetch(req).then(r => { if (r && r.ok) c.put("./index.html", r.clone()); }).catch(() => {}); }
        return hit;
      }
      try {
        const resp = await fetch(req);
        if (resp && resp.ok) c.put(req, resp.clone());
        return resp;
      } catch (e) {
        if (req.mode === "navigate") {
          const shell = await c.match("./index.html") || await c.match("./");
          if (shell) return shell;
        }
        return new Response("", { status: 504 });
      }
    })());
    return;
  }

  // الماتشات: من الشبكة على طول (الوسيط بتاعنا)، عشان مايتخزنش ويبان قديم
  if (url.hostname.endsWith("workers.dev")) {
    event.respondWith(fetch(req).catch(() => new Response("", { status: 504 })));
    return;
  }

  // الجو: من الشبكة على طول، عشان مايتخزنش ويبان قديم
  if (url.hostname === "api.open-meteo.com") {
    event.respondWith(fetch(req).catch(() => new Response("", { status: 504 })));
    return;
  }

  // مصادر خارجية (خطوط، Firebase، quran.com): من الكاش وبنحدّثه في الخلفية
  event.respondWith((async () => {
    const c = await caches.open(SHELL);
    const hit = await c.match(req);
    const net = fetch(req).then(r => { if (r && (r.ok || r.type === "opaque")) c.put(req, r.clone()); return r; }).catch(() => null);
    if (hit) return hit;
    const r = await net;
    return r || new Response("", { status: 504 });
  })());
});
