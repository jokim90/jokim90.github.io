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
     · Voice on (English): HeadTTS runs a neural voice in the browser (WebGPU/WASM).
       The model is downloaded only when the visitor turns the voice on.
       Korean audio is planned through a TTS relay on the Ryoony backend.

   Everything loads lazily, when the section comes near the viewport, so the
   rest of the page does not pay for the 3D model.
*/

const box = document.getElementById("ryoony-avatar");
const agent = document.getElementById("career-agent");
const REDUCE = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const HEADTTS = "https://cdn.jsdelivr.net/npm/@met4citizen/headtts@1.4";

const STATUS = {
  en: { loading: "Loading Ryoony…", ready: "Ryoony is listening", thinking: "Ryoony is thinking…",
        speaking: "Ryoony is answering", voiceLoading: "Loading voice (first time only)…",
        failed: "The 3D avatar could not load in this browser.", voiceFailed: "Voice is unavailable in this browser; lip-sync stays on." },
  ko: { loading: "류니를 불러오는 중…", ready: "류니가 듣고 있습니다", thinking: "류니가 생각하는 중…",
        speaking: "류니가 답하는 중", voiceLoading: "음성을 불러오는 중 (처음 한 번만)…",
        failed: "이 브라우저에서는 3D 아바타를 불러올 수 없습니다.", voiceFailed: "이 브라우저에서는 음성을 쓸 수 없어 입 모양만 표시합니다." },
};
const pageLang = () => (document.documentElement.lang || "en").startsWith("ko") ? "ko" : "en";

if (box && agent) {
  const stage = box.querySelector(".ry-avatar-stage");
  const statusEl = box.querySelector(".ry-avatar-status");
  const voiceBtn = box.querySelector(".ry-voice");
  let head = null, tts = null, ttsLoading = null, voiceOn = false;
  let lastStatus = "loading";

  const setStatus = (key) => { lastStatus = key; statusEl.textContent = STATUS[pageLang()][key] || ""; box.dataset.state = key; };
  new MutationObserver(() => setStatus(lastStatus)).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  setStatus("loading");

  async function init() {
    try {
      const { TalkingHead } = await import("talkinghead");
      head = new TalkingHead(stage, {
        ttsEndpoint: "",                 // no Google TTS: speech comes from HeadTTS or is silent
        lipsyncModules: ["en"],
        lipsyncLang: "en",
        cameraView: box.dataset.view || "head",
        cameraRotateEnable: false, cameraPanEnable: false, cameraZoomEnable: false,
        modelFPS: REDUCE ? 20 : 30,
        lightAmbientIntensity: 1.6,
        lightDirectIntensity: 18,
        lightDirectColor: 0x9fdcff,      // a cool broadcast key light, to sit with the page palette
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
        baseline: { eyeBlinkLeft: 0.12, eyeBlinkRight: 0.12 },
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

  // ---- voice (HeadTTS, English) -------------------------------------------
  async function loadVoice() {
    if (tts) return tts;
    if (ttsLoading) return ttsLoading;
    setStatus("voiceLoading");
    ttsLoading = (async () => {
      const { HeadTTS } = await import(`${HEADTTS}/+esm`);
      const t = new HeadTTS({
        endpoints: ["webgpu", "wasm"],
        audioCtx: head.audioCtx,
        workerModule: `${HEADTTS}/modules/worker-tts.mjs`,
        dictionaryURL: `${HEADTTS}/dictionaries/`,
        languages: ["en-us"],
        voices: [box.dataset.voice || "af_bella"],
        defaultVoice: box.dataset.voice || "af_bella",
      });
      await t.connect();
      t.onmessage = (m) => {
        if (m.type === "audio") head.speakAudio(m.data, {}, null);
        else if (m.type === "error") console.warn("[ryoony-avatar] tts", m.data && m.data.error);
      };
      t.onend = () => setStatus("ready");
      tts = t;
      setStatus("ready");
      return t;
    })().catch((err) => {
      console.error("[ryoony-avatar] voice", err);
      ttsLoading = null; voiceOn = false; voiceBtn.setAttribute("aria-pressed", "false");
      setStatus("voiceFailed");
      return null;
    });
    return ttsLoading;
  }

  voiceBtn.addEventListener("click", async () => {
    voiceOn = !voiceOn;
    voiceBtn.setAttribute("aria-pressed", String(voiceOn));
    if (!head) return;
    if (head.audioCtx && head.audioCtx.state === "suspended") head.audioCtx.resume();
    if (voiceOn) await loadVoice(); else { head.stopSpeaking(); }
  });

  // ---- speaking -------------------------------------------------------------
  function clean(text) {
    return String(text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[*_`#>\[\]]/g, "")
      .replace(/\((?:https?:)?\/\/[^)]+\)/g, "")
      .replace(/\s+/g, " ").trim();
  }

  async function speak(text, lang) {
    if (!head || !head.armature) return;
    text = clean(text);
    if (!text) return;
    head.stopSpeaking();
    setStatus("speaking");
    if (lang !== "ko" && voiceOn) {
      const t = await loadVoice();
      if (t) { t.synthesize({ input: text }); return; }
    }
    // Silent lip-sync: TalkingHead times mouth shapes against an audio clip, so a
    // clip of silence as long as the sentence gives the timing without any sound.
    const r = lang === "ko" ? hangulVisemes(text) : englishWords(text);
    const sr = head.audioCtx.sampleRate;
    r.audio = head.audioCtx.createBuffer(1, Math.ceil(sr * (r.total + 250) / 1000), sr);
    head.speakAudio(r, { lipsyncLang: "en" });
    clearTimeout(speak.t);
    speak.t = setTimeout(() => setStatus("ready"), r.total + 400);
  }

  agent.addEventListener("ryoony:thinking", () => {
    if (!head) return;
    head.stopSpeaking();
    setStatus("thinking");
    head.lookAtCamera(800);
  });
  agent.addEventListener("ryoony:answer", (e) => speak(e.detail && e.detail.text, e.detail && e.detail.lang));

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
