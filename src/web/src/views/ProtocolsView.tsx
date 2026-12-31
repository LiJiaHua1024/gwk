import React, { useEffect, useState } from "react";
import { Check, Copy, Play } from "lucide-react";
import { apiRequest } from "../api";
import type { SentinelRequest } from "../../../shared/types";

interface PromptBundle {
  customInstructionsZh: string;
  customInstructionsEn: string;
  included?: {
    continueEnabled: boolean;
    diskCleanupEnabled: boolean;
    driveWriteEnabled: boolean;
    helpEnabled: boolean;
  };
  classifierPrompt: string;
}

export function ProtocolsView() {
  const [prompts, setPrompts] = useState<PromptBundle | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [sample, setSample] = useState(
    "本轮已跑满 120 步上限，剩余验证尚未完成。\n\n```text\n示例里提到 <<<GW_REQ:DISK_CLEANUP>>> 不会被触发\n```\n> 引用中的 <<<GW_REQ:HELP: 测试>>> 也不会被触发\n\n<<<GW_REQ:CONTINUE>>>",
  );
  const [parsed, setParsed] = useState<SentinelRequest[]>([]);

  useEffect(() => {
    apiRequest<PromptBundle>("/api/prompts").then(setPrompts).catch(() => {});
    apiRequest<{ requests: SentinelRequest[] }>("/api/sentinel/test", {
      method: "POST",
      body: JSON.stringify({ text: sample }),
    }).then((res) => setParsed(res.requests)).catch(() => {});
  }, []);

  const copy = (key: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const runTest = async () => {
    const res = await apiRequest<{ requests: SentinelRequest[] }>("/api/sentinel/test", {
      method: "POST",
      body: JSON.stringify({ text: sample }),
    });
    setParsed(res.requests);
  };

  return (
    <>
      {prompts?.included && (
        <div className="card-tonal" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 12 }}>
          <span style={{ color: "var(--md-on-surface-variant)" }}>已按当前配置自动裁剪指令行（未就绪的能力不会写入 Prompt，防止模型空等）：</span>
          <span className={`chip ${prompts.included.continueEnabled ? "chip-success" : ""}`}>CONTINUE {prompts.included.continueEnabled ? "已含" : "已省"}</span>
          <span className={`chip ${prompts.included.diskCleanupEnabled ? "chip-success" : ""}`}>DISK_CLEANUP {prompts.included.diskCleanupEnabled ? "已含" : "已省"}</span>
          <span className={`chip ${prompts.included.driveWriteEnabled ? "chip-success" : ""}`}>DRIVE_WRITE {prompts.included.driveWriteEnabled ? "已含" : "已省"}</span>
          <span className={`chip ${prompts.included.helpEnabled ? "chip-success" : "chip-warning"}`}>HELP {prompts.included.helpEnabled ? "已含" : "已省（未配 Manager/Notify）"}</span>
        </div>
      )}
      <div className="split-2">
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>自定义指令 / 全局记忆（中文版）</h2>
            <button className="btn btn-tonal" onClick={() => prompts && copy("zh", prompts.customInstructionsZh)}>
              {copiedKey === "zh" ? <><Check size={14} /> 已复制</> : <><Copy size={14} /> 复制</>}
            </button>
          </div>
          <pre className="code-box">{prompts?.customInstructionsZh || "加载中…"}</pre>
        </section>

        <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>Custom Instructions (English)</h2>
            <button className="btn btn-tonal" onClick={() => prompts && copy("en", prompts.customInstructionsEn)}>
              {copiedKey === "en" ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy</>}
            </button>
          </div>
          <pre className="code-box">{prompts?.customInstructionsEn || "Loading…"}</pre>
        </section>
      </div>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>哨兵解析器在线自测</h2>
          <button className="btn btn-primary" onClick={() => void runTest()}><Play size={14} /> 测试解析</button>
        </div>
        <textarea className="textarea mono" style={{ minHeight: 150 }} value={sample} onChange={(e) => setSample(e.target.value)} />
        <pre className="code-box mono">{JSON.stringify(parsed, null, 2)}</pre>
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>有监督四分类 Judge Prompt（只读预览）</h2>
        <pre className="code-box">{prompts?.classifierPrompt || "加载中…"}</pre>
      </section>
    </>
  );
}
