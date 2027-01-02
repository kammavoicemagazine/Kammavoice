"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Download, Share } from "lucide-react";

type InstallChoice = { outcome: "accepted" | "dismissed"; platform: string };
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<InstallChoice>;
};

const subscribeToBrowser = () => () => undefined;
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
const isIosDevice = () => /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export default function CalendarInstallPrompt() {
  const [promptEvent, setPromptEvent] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const standalone = useSyncExternalStore(subscribeToBrowser, isStandalone, () => false);
  const ios = useSyncExternalStore(subscribeToBrowser, isIosDevice, () => false);

  useEffect(() => {
    if (isStandalone()) return;
    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as InstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    void navigator.serviceWorker?.register("/calendar-sw.js", { scope: "/calendar/" }).catch(() => undefined);
    return () => window.removeEventListener("beforeinstallprompt", onBeforeInstall);
  }, []);

  const install = async () => {
    if (!promptEvent) return;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    setPromptEvent(null);
    if (choice.outcome === "accepted") setInstalled(true);
  };

  if (standalone || installed) return null;
  if (promptEvent) {
    return <button type="button" onClick={() => void install()} className="mt-5 inline-flex min-h-10 items-center gap-2 rounded-full border border-[#c8bdab] bg-white/65 px-4 text-xs font-semibold text-[#494438] hover:bg-white"><Download size={15} /> Add Kamma Voice Calendar to your Home Screen</button>;
  }
  if (ios) {
    return <details className="mt-5 max-w-sm rounded-xl border border-[#d0c4b2] bg-white/45 px-4 py-3 text-left text-xs text-[#5f584b]">
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 font-semibold"><Share size={14} /> Add Kamma Voice Calendar to your Home Screen</summary>
      <p className="mt-2 leading-relaxed">In Safari, tap Share, choose Add to Home Screen, then tap Add.</p>
    </details>;
  }
  return null;
}
