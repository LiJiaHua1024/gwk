import React, { useEffect, useState } from "react";
import { Check, Copy, Play } from "lucide-react";
import { apiRequest, copyText, type NotifyFn } from "../api";
import type { SentinelRequest } from "../../../shared/types";

interface PromptEntry {
  kind: "CONTINUE" | "DISK_CLEANUP" | "DRIVE_WRITE" | "HELP";
  text: string;
}

interface PromptBundle {
  customInstructionsZh: string;
  customInstructionsEn: string;
  customInstructionEntriesZh?: PromptEntry[];
  customInstructionEntriesEn?: PromptEntry[];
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
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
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

  const currentEntries: PromptEntry[] = !prompts
    ? []
    : (lang === "zh" ? prompts.customInstructionEntriesZh : prompts.customInstructionEntriesEn) || [];

  const currentMemory = !prompts
    ? ""
    : (lang === "zh" ? prompts.globalMemoryZh : prompts.globalMemoryEn);

  const placementHint = target === "instructions"
    ? (lang === "zh"
      ? "设置 → 个性化智能服务 → 给 Gemini 的指令 → 逐条添加"
      : "Settings → Personalization → Instructions for Gemini → Add one by one")
    : (lang === "zh"
      ? "打开 Gemini Work 对话直接发送"
      : "Send directly in a Gemini Work chat");

  const copyValue = async (key: string, text: string, label: string) => {
    if (!text) return;
    const ok = await copyText(text);
    if (ok) {
      setCopiedKey(key);
      notify(label);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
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
                onClick={() => { setTarget("instructions"); setCopiedKey(null); }}
              >
                自定义指令
              </button>
              <button
                type="button"
                className={target === "memory" ? "active" : ""}
                onClick={() => { setTarget("memory"); setCopiedKey(null); }}
              >
                全局记忆
              </button>
            </div>
            <div className="segmented" role="tablist">
              <button
                type="button"
                className={lang === "zh" ? "active" : ""}
                onClick={() => { setLang("zh"); setCopiedKey(null); }}
              >
                中文
              </button>
              <button
                type="button"
                className={lang === "en" ? "active" : ""}
                onClick={() => { setLang("en"); setCopiedKey(null); }}
              >
                English
              </button>
            </div>
          </div>

          {target === "memory" && (
            <button
              className="btn btn-primary"
              disabled={!currentMemory}
              onClick={() => void copyValue("memory", currentMemory, "已复制全局记忆指令")}
            >
              {copiedKey === "memory" ? <><Check size={14} /> 已复制</> : <><Copy size={14} /> 复制</>}
            </button>
          )}
        </div>

        <div style={{ fontSize: 13, color: "var(--md-on-surface-variant)" }}>{placementHint}</div>

        {target === "instructions" ? (
          currentEntries.length === 0 ? (
            <div className="prompt-surface">加载中</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {currentEntries.map((entry) => {
                const isCopied = copiedKey === entry.kind;
                return (
                  <div
                    key={entry.kind}
                    className="prompt-surface"
                    style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "16px 18px" }}
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
                      <span className="tag tag-ok" style={{ width: "fit-content" }}>{entry.kind}</span>
                      <div style={{ lineHeight: 1.7 }}>{entry.text}</div>
                    </div>
                    <button
                      type="button"
                      className={`btn ${isCopied ? "btn-tonal" : ""}`}
                      onClick={() => void copyValue(entry.kind, entry.text, `已复制 ${entry.kind}`)}
                    >
                      {isCopied ? <><Check size={14} /> 已复制</> : <><Copy size={14} /> 复制</>}
                    </button>
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <>
            <div className="prompt-surface">{currentMemory || "加载中"}</div>
            {prompts?.included && (
              <div className="conv-tags">
                {prompts.included.continueEnabled && <span className="tag tag-ok">CONTINUE</span>}
                {prompts.included.diskCleanupEnabled && <span className="tag tag-ok">DISK_CLEANUP</span>}
                {prompts.included.driveWriteEnabled && <span className="tag tag-ok">DRIVE_WRITE</span>}
                {prompts.included.helpEnabled && <span className="tag tag-ok">HELP</span>}
              </div>
            )}
          </>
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
