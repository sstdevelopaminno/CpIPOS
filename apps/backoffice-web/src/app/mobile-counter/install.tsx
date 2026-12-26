"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

type InstallPromptEvent = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
function subscribe(listener: () => void) {
  const media = window.matchMedia("(display-mode: standalone)");
  media.addEventListener("change", listener);
  window.addEventListener("appinstalled", listener);
  return () => {
    media.removeEventListener("change", listener);
    window.removeEventListener("appinstalled", listener);
  };
}
function serverSnapshot() { return false; }

export default function MobileCounterInstall() {
  const standalone = useSyncExternalStore(subscribe, isStandalone, serverSnapshot);
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPromptEvent);
    };
    const onInstalled = () => { setInstalled(true); setPrompt(null); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  async function install() {
    if (!prompt) { setShowHelp(true); return; }
    setPrompt(null);
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice.outcome === "dismissed") setShowHelp(true);
    } catch {
      setShowHelp(true);
    }
  }

  if (standalone || installed) return null;
  return (
    <section aria-label="ติดตั้งเว็บแอป" style={{ background: "#fff", borderRadius: 12, padding: 16 }}>
      <button type="button" onClick={() => void install()} style={{ width: "100%", padding: 14, border: 0, borderRadius: 10, color: "#fff", background: "#102b49", fontSize: 16 }}>
        {prompt ? "ติดตั้ง CpiPOS Mobile" : "วิธีติดตั้งบนมือถือ"}
      </button>
      {showHelp && <div role="status" style={{ fontSize: 14, lineHeight: 1.6 }}>
        <p>iPhone / iPad: เปิดใน Safari → แชร์ → เพิ่มไปยังหน้าจอโฮม → เปิดเป็นเว็บแอป (หากมีตัวเลือก)</p>
        <p>Android: เปิดใน Chrome → เมนู ⋮ → ติดตั้งแอป หรือเพิ่มไปยังหน้าจอหลัก</p>
        <p>เปิดจากไอคอนเพื่อใช้งาน ต้องเชื่อมต่ออินเทอร์เน็ต และใช้สิทธิ์เครื่องขายเดิมที่ได้รับอนุญาต</p>
      </div>}
    </section>
  );
}
