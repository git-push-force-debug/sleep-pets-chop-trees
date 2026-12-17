// Some browsers still expose recognition under the webkit name.
interface Listener {
  lang: string;
  interimResults: boolean;
  onresult(event: { results: SpeechRecognitionResultList }): void;
  onerror(event: { error: string }): void;
  onend(): void;
  start(): void;
  abort(): void;
}

type Browser = Window & {
  SpeechRecognition?: new () => Listener;
  webkitSpeechRecognition?: new () => Listener;
};

export function recognition() {
  const browser = window as Browser;
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export function listen(lang: string, show: (text: string) => void, send: (text: string) => void, fail: (error: string) => void) {
  const Recognition = recognition();
  if (!Recognition) return;
  let active = true;
  let final = '';
  try {
    const mic = new Recognition();
    mic.lang = lang;
    mic.interimResults = true;
    mic.onresult = ({ results }) => {
      if (!active) return;
      // Each event contains the whole turn, including revised interim words.
      const parts = Array.from(results);
      final = parts.filter(part => part.isFinal).map(part => part[0]?.transcript).join(' ').trim();
      // Start the reply as soon as the whole turn is final. Ignore a late onend.
      if (final && parts.every(part => part.isFinal)) {
        active = false;
        mic.abort();
        send(final);
      } else show(parts.map(part => part[0]?.transcript).join(' ').trim());
    };
    mic.onerror = ({ error }) => {
      if (!active) return;
      active = false;
      fail(error);
    };
    mic.onend = () => {
      if (!active) return;
      active = false;
      if (final) send(final);
      else fail('no-speech');
    };
    mic.start();
    return () => {
      active = false;
      mic.abort();
    };
  } catch {
    active = false;
    fail('audio-capture');
  }
}

// Keep formatting on the card. Let the selected voice pronounce the digits.
export function plainText(text: string, zh: boolean) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+|\p{Extended_Pictographic}|\uFE0F/gu, '')
    .replace(/^\s*(?:[-•]|\d+[.)])\s+/gm, '')
    .replace(/[*#`~_]/g, '')
    .replace(/\s*\|\s*/g, ', ')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\$([\d.]*\d)(?:\s+cash\b)?/gi, zh ? '$1 现金' : '$1 cash')
    .replace(/(\d+(?:\.\d+)?)%/g, zh ? '百分之$1' : '$1 percent')
    .replace(/\b[x×](\d+(?:\.\d+)?)\b|\b(\d+(?:\.\d+)?)[x×]\b/gi, zh ? '$1$2 倍' : '$1$2 times')
    .replace(/(\d+)\/(\d+)/g, zh ? '$2 中的 $1' : '$1 out of $2')
    .replace(/(\d)[–-](?=\d)/g, zh ? '$1 到 ' : '$1 to ')
    .replace(/&/g, zh ? '和' : ' and ')
    .replace(/\+(?=\d)/g, zh ? '额外 ' : 'an extra ')
    .replace(/\s+/g, ' ').trim();
}

// Older conversations have no spoken field. Only use their opening paragraph.
export function shortAnswer(text: string, zh: boolean) {
  const plain = plainText(text.split('\n')[0] ?? '', zh);
  const sentences = new Intl.Segmenter(zh ? 'zh' : 'en', { granularity: 'sentence' });
  let result = '';
  for (const { segment } of sentences.segment(plain)) {
    if (result && (result + segment).trim().split(/\s+/).length > 40) break;
    if ((result + segment).length > (zh ? 100 : 270)) break;
    result += segment;
    if ((result.match(/[.!?。！？](?=\s|$)|[。！？]/g)?.length ?? 0) >= 3) break;
  }
  return result.trim() || (zh ? '详细信息在回答里。' : 'I’ve put the details in the answer.');
}

// Use Samantha when available. Otherwise respect the device's language and default.
export function speak(text: string, lang: string, done: () => void, fail: () => void) {
  const synth = window.speechSynthesis;
  const voices = synth.getVoices?.().filter(v => v.lang.startsWith(lang.slice(0, 2))) ?? [];
  const voice = voices.find(v => v.name === 'Samantha') ?? voices.find(v => v.default)
    ?? voices.find(v => v.lang === lang);
  const plain = plainText(text, lang === 'zh-CN');
  // Preserve sentence rhythm and only split unusually long sentences at a pause.
  const sentences = new Intl.Segmenter(lang, { granularity: 'sentence' });
  const parts = Array.from(sentences.segment(plain), item => item.segment.trim())
    .flatMap(line => line.match(/.{1,180}(?:[,，、]\s*|\s|$)|.{1,180}/gu) ?? []);
  let active = true;
  function next() {
    if (!active) return;
    const part = parts.shift();
    if (!part) return done();
    try {
      const line = new SpeechSynthesisUtterance(part);
      if (voice) line.voice = voice;
      line.lang = voice?.lang ?? lang;
      line.rate = 1.05;
      line.pitch = 1;
      line.onend = next;
      line.onerror = () => { if (active) fail(); };
      synth.speak(line);
    } catch {
      fail();
    }
  }
  next();
  return () => {
    active = false;
    synth.cancel();
  };
}

// This meter never stores audio. It also powers hands-free interruption.
export function meter(element: HTMLElement, interrupt?: () => void) {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) return;
  let closed = false;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let frame = 0;

  function close() {
    closed = true;
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track => track.stop());
    void context?.close();
    element.style.removeProperty('--level');
  }

  async function start() {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (closed) return close();
    context = new AudioContext();
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    analyser.fftSize = 1024;
    const samples = new Float32Array(analyser.fftSize);
    const startTime = performance.now();
    let loudSince = 0;
    let background = 0;
    function update(now: number) {
      if (closed) return;
      analyser.getFloatTimeDomainData(samples);
      const volume = Math.sqrt(samples.reduce((sum, n) => sum + n * n, 0) / samples.length);
      element.style.setProperty('--level', String(Math.min(1, volume * 9)));
      // Learn the speaker bleed first. Ignore short taps and isolated peaks.
      if (now - startTime < 450) background = Math.max(background, volume);
      else if (interrupt && volume > Math.max(0.045, background * 1.7)) {
        if (!loudSince) loudSince = now;
        if (now - loudSince > 170) return interrupt();
      } else loudSince = 0;
      frame = requestAnimationFrame(update);
    }
    frame = requestAnimationFrame(update);
  }
  // Recognition still works on devices that don't allow a separate audio meter.
  void start().catch(close);
  return close;
}
