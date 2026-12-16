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
      show(parts.map(part => part[0]?.transcript).join(' ').trim());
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

export function speak(text: string, lang: string, done: () => void, fail: () => void) {
  const plain = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*#`~]/g, '').replace(/\s*\|\s*/g, ', ');
  // Short phrases avoid long utterances stalling in some speech engines.
  const parts = plain.match(/.{1,150}(?:[.!?。！？]|\s|$)|.{1,150}/gu) ?? [];
  let active = true;
  function next() {
    if (!active) return;
    const part = parts.shift();
    if (!part) return done();
    try {
      const line = new SpeechSynthesisUtterance(part);
      line.lang = lang;
      line.onend = next;
      line.onerror = () => { if (active) fail(); };
      window.speechSynthesis.speak(line);
    } catch {
      fail();
    }
  }
  next();
  return () => {
    active = false;
    window.speechSynthesis.cancel();
  };
}
