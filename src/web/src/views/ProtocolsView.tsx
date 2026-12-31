import React, { useEffect, useState } from "react";
import { Check, Copy, Play } from "lucide-react";
import { apiRequest, copyText, type NotifyFn } from "../api";
import type { SentinelRequest } from "../../../shared/types";

interface PromptBundle {
  customInstructionsZh: string;
  customInstructionsEn: string;
  globalMemoryZh: string;
  globalMemoryEn: string;
  included?: {
    continueEnabled: boolean;
    diskCleanupEnabled: boolean;
    driveWriteEnabled: boolean;
    helpEnabled: boolean;
  };
  classifierPrompt: string;
}

export function ProtocolsView({ configVersion, notify }: { configVersion: string; notify: NotifyFn }) {
  const [prompts, setPrompts] = useState<PromptBundle | null>(null);
  const [target, setTarget] = useState<"instructions" | "memory">("instructions");
  const [lang, setLang] = useState<"zh" | "en">("zh");
  const [copied, setCopied] = useState(false);
  const [testing, setTesting] = useState(false);
  const [sample, setSample] = useState(
    "本轮已跑满 120 步上限，剩余验证尚未完成。\n\n```text\n示例里提到 <<<GW_REQ:DISK_CLEANUP>>> 不会被触发\n```\n> 引用中的 <<<GW_REQ:HELP: 测试>>> 也不会被触发\n\n<<<GW_REQ:CONTINUE>>>",
  );
  const [parsed, setParsed] = useState<SentinelRequest[]>([]);

  useEffect(() => {
    apiRequest<PromptBundle>("/api/prompts")
      .then(setPrompts)
      .catch((e) => notify(`加载协议失败：${String(e?.message || e)}`, "error"));
  }, [configVersion, notify]);

  useEffect(() => {
    apiRequest<{ requests: SentinelRequest[] }>("/api/sentinel/test", {
      method: "POST",
      body: JSON.stringify({ text: sample }),
    }).then((res) => setParsed(res.requests)).catch(() => {});
  }, []);

  const currentText = !prompts
    ? ""
    : target === "instructions"
    ? (lang === "zh" ? prompts.customInstructionsZh : prompts.customInstructionsEn)
    : (lang === "zh" ? prompts.globalMemoryZh : prompts.globalMemoryEn);

  const placementHint = target === "instructions"
    ? (lang === "zh"
      ? "设置 → 个性化智能服务 → 给 Gemini 的指令 → 添加"
      : "Settings → Personalization → Instructions for Gemini → Add")
    : (lang === "zh"
      ? "打开 Gemini Work 对话直接发送"
      : "Send directly in a Gemini Work chat");

  const copy = async () => {
    if (!currentText) return;
    const ok = await copyText(currentText);
    if (ok) {
      setCopied(true);
      notify(target === "instructions" ? "已复制自定义指令" : "已复制全局记忆指令");
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      notify("浏览器拒绝复制，请手动选中复制", "error");
    }
  };

  const runTest = async () => {
    setTesting(true);
    try {
      const res = await apiRequest<{ requests: SentinelRequest[] }>("/api/sentinel/test", {
        method: "POST",
        body: JSON.stringify({ text: sample }),
      });
      setParsed(res.requests);
      notify(`解析完成（命中 ${res.requests.length} 条）`);
    } catch (e) {
      notify(`解析失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div className="segmented segmented-equal" role="tablist">
              <button
                type="button"
                className={target === "instructions" ? "active" : ""}
                onClick={() => { setTarget("instructions"); setCopied(false); }}
              >
                自定义指令
              </button>
              <button
                type="button"
                className={target === "memory" ? "active" : ""}
                onClick={() => { setTarget("memory"); setCopied(false); }}
              >
                全局记忆
              </button>
            </div>
            <div className="segmented" role="tablist">
              <button
                type="button"
                className={lang === "zh" ? "active" : ""}
                onClick={() => { setLang("zh"); setCopied(false); }}
              >
                中文
              </button>
              <button
                type="button"
                className={lang === "en" ? "active" : ""}
                onClick={() => { setLang("en"); setCopied(false); }}
              >
                English
              </button>
            </div>
          </div>

          <button className="btn btn-primary" disabled={!currentText} onClick={() => void copy()}>
            {copied ? <><Check size={14} /> 已复制</> : <><Copy size={14} /> 复制</>}
          </button>
        </div>

        <div style={{ fontSize: 13, color: "var(--md-on-surface-variant)" }}>{placementHint}</div>

        <div className="prompt-surface">{currentText || "加载中"}</div>

        {prompts?.included && (
          <div className="conv-tags">
            {prompts.included.continueEnabled && <span className="tag tag-ok">CONTINUE</span>}
            {prompts.included.diskCleanupEnabled && <span className="tag tag-ok">DISK_CLEANUP</span>}
            {prompts.included.driveWriteEnabled && <span className="tag tag-ok">DRIVE_WRITE</span>}
            {prompts.included.helpEnabled && <span className="tag tag-ok">HELP</span>}
          </div>
        )}
      </section>

      <details className="card disclosure">
        <summary>解析测试</summary>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 14 }}>
          <textarea className="textarea mono" style={{ minHeight: 140 }} value={sample} onChange={(e) => setSample(e.target.value)} />
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button className="btn" disabled={testing} onClick={() => void runTest()}>
              <Play size={14} /> {testing ? "运行中" : "运行"}
            </button>
          </div>
          <pre className="code-box mono">{JSON.stringify(parsed, null, 2)}</pre>
        </div>
      </details>

      <details className="card disclosure">
        <summary>分类器 Prompt</summary>
        <div className="prompt-surface" style={{ marginTop: 14 }}>{prompts?.classifierPrompt || "加载中"}</div>
      </details>
    </>
  );
}
