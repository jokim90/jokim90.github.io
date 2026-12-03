/* Ryoony avatar — a talking 3D face beside the interview widget.

   Markup (in the Ryoony section):
     <figure id="ryoony-avatar" data-avatar="URL.glb" data-body="F"> … </figure>

   The interview widget (widget.js) fires events on #career-agent:
     ryoony:thinking  — a question was sent
     ryoony:answer    — { text, lang } an answer (or greeting) arrived

   Speech:
     · Voice off (default): the avatar lip-syncs silently while the text types out.
       English uses TalkingHead's own English lip-sync; Korean uses the small
       Hangul-to-viseme mapper below (vowel → mouth shape, ㅁㅂㅍ → closed lips).
     · Voice on: the Ryoony backend (POST /speak) returns Jo's cloned voice with
       character timings for the answer it just gave. The request carries no
       text, only the session and turn, so the voice can only say what Ryoony
       answered. If the voice is unavailable the avatar falls back to silent lip-sync.

   Everything loads lazily, when the section comes near the viewport, so the
   rest of the page does not pay for the 3D model.
*/

const box = document.getElementById("ryoony-avatar");
const agent = document.getElementById("career-agent");
const REDUCE = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const STATUS = {
  en: { loading: "Loading Ryoony…", ready: "Ryoony is listening", thinking: "Ryoony is thinking…",
        speaking: "Ryoony is answering", voiceLoading: "Getting Ryoony's voice…",
        failed: "The 3D avatar could not load in this browser.", voiceFailed: "Voice is unavailable right now; lip-sync stays on.",
        voiceBudget: "Today's voice allowance is used up; lip-sync stays on." },
  ko: { loading: "류니를 불러오는 중…", ready: "류니가 듣고 있습니다", thinking: "류니가 생각하는 중…",
        speaking: "류니가 답하는 중", voiceLoading: "류니의 목소리를 가져오는 중…",
        failed: "이 브라우저에서는 3D 아바타를 불러올 수 없습니다.", voiceFailed: "지금은 음성을 쓸 수 없어 입 모양만 표시합니다.",
        voiceBudget: "오늘 음성 사용량을 다 써서 입 모양만 표시합니다." },
};
const pageLang = () => (document.documentElement.lang || "en").startsWith("ko") ? "ko" : "en";

if (box && agent) {
  const stage = box.querySelector(".ry-avatar-stage");
  const statusEl = box.querySelector(".ry-avatar-status");
  const voiceBtn = box.querySelector(".ry-voice");
  let head = null, voiceOn = false, speakSeq = 0;
  const speakUrl = (agent.dataset.endpoint || "").replace(/\/ask$/, "/speak");
  let lastStatus = "loading";

  const setStatus = (key) => { lastStatus = key; statusEl.textContent = STATUS[pageLang()][key] || ""; box.dataset.state = key; };
  new MutationObserver(() => setStatus(lastStatus)).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  setStatus("loading");

  async function init() {
    try {
      const { TalkingHead } = await import("talkinghead");
      head = new TalkingHead(stage, {
        ttsEndpoint: "",                 // no Google TTS: the voice comes from the Ryoony backend, or lip-sync is silent
        lipsyncModules: ["en"],
        lipsyncLang: "en",
        cameraView: box.dataset.view || "upper",
        cameraDistance: -1.0, cameraY: 0.09,   // closer than the stock "upper" view: head and shoulders
        cameraRotateEnable: false, cameraPanEnable: false, cameraZoomEnable: false,
        modelFPS: REDUCE ? 20 : 30,
        lightAmbientIntensity: 0.9, lightAmbientColor: 0xfff1e6,
        lightDirectIntensity: 7, lightDirectColor: 0xffe2c8,   // warm key light: the face texture is a photo
        lightSpotIntensity: 0,
        avatarIdleEyeContact: 0.35,
        avatarIdleHeadMove: 0.5,
        avatarSpeakingEyeContact: 0.75,
        avatarSpeakingHeadMove: 0.55,
        avatarListeningEyeContact: 0.8,
      });
      await head.showAvatar({
        url: box.dataset.avatar,
        body: box.dataset.body || "F",
        avatarMood: "neutral",
        lipsyncLang: "en",
        baseline: { headRotateX: -0.05, eyeBlinkLeft: 0.15, eyeBlinkRight: 0.15 },
      });
      // Avaturn's hair picks up the key light and reads grey; make it a matte, clearly black.
      head.armature.traverse((o) => {
        if (o.isMesh && /hair/i.test(o.name + (o.material && o.material.name))) {
          const m = o.material;
          m.color.setScalar(0.45); m.roughness = 1; m.metalness = 0; m.envMapIntensity = 0; m.needsUpdate = true;
        }
      });
      box.ryoonyHead = head;              // handle for debugging in the console
      box.classList.add("is-ready");
      setStatus("ready");
      document.addEventListener("visibilitychange", () => document.hidden ? head.stop() : head.start());
    } catch (err) {
      console.error("[ryoony-avatar]", err);
      box.classList.add("is-failed");
      setStatus("failed");
    }
  }

  // ---- voice (Jo's cloned voice, from the Ryoony backend) -------------------
  // The answer is voiced in parts (sentence groups). Part 0 is short so speech starts
  // quickly; later parts are fetched while the earlier ones play.
  async function fetchVoice(d, part) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const res = await fetch(speakUrl, { method: "POST", headers: { "Content-Type": "application/json" }, signal: ctl.signal,
        body: JSON.stringify({ visitor_id: d.visitor_id, session_id: d.session_id, turn: d.turn, part }) });
      if (!res.ok) {
        let detail = ""; try { detail = (await res.json()).detail || ""; } catch (_) {}
        const err = new Error(`speak ${res.status} ${detail}`); err.budget = /budget/.test(detail); throw err;
      }
      const v = await res.json();
      const bin = atob(v.audio), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const audio = await head.audioCtx.decodeAudioData(bytes.buffer);
      return { parts: v.parts || 1, clip: { audio, ...timedLipsync(v.chars || [], v.starts || [], v.ends || [], d.lang) } };
    } finally { clearTimeout(timer); }
  }

  voiceBtn.addEventListener("click", () => {
    voiceOn = !voiceOn;
    voiceBtn.setAttribute("aria-pressed", String(voiceOn));
    agent.dataset.voice = voiceOn ? "on" : "off";   // the widget tells the server, so it can prepare the voice early
    if (!head) return;
    if (head.audioCtx && head.audioCtx.state === "suspended") head.audioCtx.resume();
    if (!voiceOn) { speakSeq++; head.stopSpeaking(); setStatus("ready"); }
  });

  // ---- speaking -------------------------------------------------------------
  function clean(text) {
    return String(text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[*_`#>\[\]]/g, "")
      .replace(/\((?:https?:)?\/\/[^)]+\)/g, "")
      .replace(/\s+/g, " ").trim();
  }

  async function speak(d) {
    if (!head || !head.armature || !d) return;
    const text = clean(d.text), lang = d.lang;
    if (!text) return;
    const seq = ++speakSeq;
    head.stopSpeaking();
    clearTimeout(speak.t);
    let failed = "";
    if (voiceOn && d.voice && d.turn && d.session_id && d.visitor_id && speakUrl) {
      setStatus("voiceLoading");
      try {
        let endAt = 0;
        const play = (clip) => {
          setStatus("speaking");
          head.speakAudio(clip, { lipsyncLang: "en" });   // TalkingHead queues clips one after another
          endAt = Math.max(endAt, performance.now()) + clip.audio.duration * 1000;
          clearTimeout(speak.t);
          speak.t = setTimeout(() => { if (seq === speakSeq) setStatus("ready"); }, endAt - performance.now() + 400);
        };
        const first = await fetchVoice(d, 0);
        if (seq !== speakSeq) return;             // a newer answer (or voice off) took over
        play(first.clip);
        for (let p = 1; p < first.parts; p++) {
          let next;
          try { next = await fetchVoice(d, p); } catch (err) { console.warn("[ryoony-avatar] voice part", p, err); break; }
          if (seq !== speakSeq) return;
          play(next.clip);
        }
        return;
      } catch (err) {
        console.warn("[ryoony-avatar] voice", err);
        if (seq !== speakSeq) return;
        failed = err && err.budget ? "voiceBudget" : "voiceFailed";
      }
    }
    setStatus(failed || "speaking");              // the reason stays visible while the mouth moves silently
    box.dataset.state = "speaking";
    // Silent lip-sync: TalkingHead times mouth shapes against an audio clip, so a
    // clip of silence as long as the sentence gives the timing without any sound.
    const r = lang === "ko" ? hangulVisemes(text) : englishWords(text);
    const sr = head.audioCtx.sampleRate;
    r.audio = head.audioCtx.createBuffer(1, Math.ceil(sr * (r.total + 250) / 1000), sr);
    head.speakAudio(r, { lipsyncLang: "en" });
    speak.t = setTimeout(() => { if (seq === speakSeq) setStatus("ready"); }, r.total + 400);
  }

  agent.addEventListener("ryoony:thinking", () => {
    if (!head) return;
    speakSeq++; clearTimeout(speak.t);
    head.stopSpeaking();
    setStatus("thinking");
    head.lookAtCamera(800);
  });
  agent.addEventListener("ryoony:answer", (e) => speak(e.detail));
  agent.addEventListener("ryoony:idle", () => { speakSeq++; clearTimeout(speak.t); if (head) setStatus("ready"); });

  // Browsers keep audio suspended until the visitor interacts; lip-sync timing runs on that clock.
  const wake = () => { if (head && head.audioCtx && head.audioCtx.state !== "running") head.audioCtx.resume(); };
  ["pointerdown", "keydown"].forEach((ev) => document.addEventListener(ev, wake, { passive: true }));

  // ---- lazy start ------------------------------------------------------------
  const io = new IntersectionObserver((entries) => {
    if (entries.some((x) => x.isIntersecting)) { io.disconnect(); init(); }
  }, { rootMargin: "400px 0px" });
  io.observe(box);
}

/* Hangul → Oculus visemes, timed at a calm speaking pace.
   Each syllable gets its vowel's mouth shape; ㅁ ㅂ ㅃ ㅍ before the vowel and
   ㅁ ㅂ ㅍ as a final consonant close the lips first. Good enough for silent
   lip-sync; real Korean speech will bring its own visemes from the TTS. */
function hangulVisemes(text) {
  // Medial vowels in Unicode order: ㅏ ㅐ ㅑ ㅒ ㅓ ㅔ ㅕ ㅖ ㅗ ㅘ ㅙ ㅚ ㅛ ㅜ ㅝ ㅞ ㅟ ㅠ ㅡ ㅢ ㅣ
  const V = ["aa","E","aa","E","O","E","O","E","O","aa","E","E","O","U","O","E","I","U","I","I","I"];
  const LIPS_INITIAL = new Set([6, 7, 8, 17]);         // ㅁ ㅂ ㅃ ㅍ
  const LIPS_FINAL = new Set([16, 17, 26]);            // ㅁ ㅂ ㅍ
  const visemes = [], vtimes = [], vdurations = [];
  let t = 0;
  const SYL = 165, GAP = 140, STOP = 320;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const s = code - 0xac00, ini = Math.floor(s / 588), med = Math.floor((s % 588) / 28), fin = s % 28;
      if (LIPS_INITIAL.has(ini)) { visemes.push("PP"); vtimes.push(t); vdurations.push(60); t += 50; }
      visemes.push(V[med] || "aa"); vtimes.push(t); vdurations.push(SYL - 30); t += SYL - 30;
      if (LIPS_FINAL.has(fin)) { visemes.push("PP"); vtimes.push(t); vdurations.push(55); t += 45; }
      else if (fin) { visemes.push("nn"); vtimes.push(t); vdurations.push(45); t += 35; }
    } else if (/[A-Za-z0-9]/.test(ch)) {
      visemes.push(/[aeiou]/i.test(ch) ? "aa" : "DD"); vtimes.push(t); vdurations.push(70); t += 70;
    } else if (/[.!?。\n]/.test(ch)) t += STOP;
    else if (/[\s,·]/.test(ch)) t += GAP;
  }
  return { words: [], wtimes: [], wdurations: [], visemes, vtimes, vdurations, total: t };
}

/* English words with an estimated speaking rhythm; TalkingHead turns each word
   into mouth shapes with its own English lip-sync rules. */
function englishWords(text) {
  const words = [], wtimes = [], wdurations = [];
  let t = 0;
  for (const raw of text.split(/\s+/)) {
    const letters = raw.replace(/[^\p{L}\p{N}]/gu, "");
    if (!letters) continue;
    const d = Math.max(160, Math.min(900, 62 * letters.length + 40));
    words.push(letters); wtimes.push(t); wdurations.push(d);
    t += d + (/[.!?]$/.test(raw) ? 380 : /[,;:]$/.test(raw) ? 200 : 70);
  }
  return { words, wtimes, wdurations, total: t };
}

/* Lip-sync from the voice's own character timings (milliseconds).
   Korean: each Hangul syllable becomes its vowel's mouth shape inside the time
   the voice actually spends on it, with closed lips for ㅁ ㅂ ㅃ ㅍ.
   English: characters are grouped into words with real start times and
   durations, and TalkingHead turns each word into mouth shapes. */
function timedLipsync(chars, starts, ends, lang) {
  const n = Math.min(chars.length, starts.length, ends.length);
  if (lang === "ko") {
    const V = ["aa","E","aa","E","O","E","O","E","O","aa","E","E","O","U","O","E","I","U","I","I","I"];
    const LIPS_INITIAL = new Set([6, 7, 8, 17]), LIPS_FINAL = new Set([16, 17, 26]);
    const visemes = [], vtimes = [], vdurations = [];
    for (let i = 0; i < n; i++) {
      const code = chars[i].codePointAt(0), t0 = starts[i], d = Math.max(40, ends[i] - starts[i]);
      if (code >= 0xac00 && code <= 0xd7a3) {
        const s = code - 0xac00, ini = Math.floor(s / 588), med = Math.floor((s % 588) / 28), fin = s % 28;
        const head = LIPS_INITIAL.has(ini) ? Math.min(60, d * 0.3) : 0;
        const tail = fin ? Math.min(60, d * 0.25) : 0;
        if (head) { visemes.push("PP"); vtimes.push(t0); vdurations.push(head); }
        visemes.push(V[med] || "aa"); vtimes.push(t0 + head); vdurations.push(Math.max(30, d - head - tail));
        if (tail) { visemes.push(LIPS_FINAL.has(fin) ? "PP" : "nn"); vtimes.push(t0 + d - tail); vdurations.push(tail); }
      } else if (/[A-Za-z0-9]/.test(chars[i])) {
        visemes.push(/[aeiou]/i.test(chars[i]) ? "aa" : "DD"); vtimes.push(t0); vdurations.push(d);
      }
    }
    return { words: [], wtimes: [], wdurations: [], visemes, vtimes, vdurations };
  }
  const words = [], wtimes = [], wdurations = [];
  let w = "", t0 = 0, t1 = 0;
  const flush = () => { if (w) { words.push(w); wtimes.push(t0); wdurations.push(Math.max(60, t1 - t0)); w = ""; } };
  for (let i = 0; i < n; i++) {
    if (/[\p{L}\p{N}']/u.test(chars[i])) { if (!w) t0 = starts[i]; w += chars[i]; t1 = ends[i]; }
    else flush();
  }
  flush();
  return { words, wtimes, wdurations };
}
