import { getFeishuRuntime } from "./runtime.js";
import type { ClawdbotConfig } from "openclaw/plugin-sdk";
import type { FeishuAccountConfig } from "./types.js";

export interface VoiceReplyConfig {
  enabled?: boolean;
  mode?: "text" | "voice" | "smart";
  whisper?: {
    command?: string;
    model?: string;
    language?: string;
    args?: string[];
  };
  maxVoiceLength?: number;
  alwaysSummarizeCode?: boolean;
  summarizeDocs?: boolean;
  summaryMaxLength?: number;
}

export interface VoiceTranscriptionResult {
  transcript: string;
  success: boolean;
  error?: string;
}

export interface VoiceSummaryResult {
  summary: string;
  needsFullText: boolean;
}

export function getVoiceReplyConfig(
  cfg: ClawdbotConfig,
  accountId?: string,
): VoiceReplyConfig | undefined {
  const core = getFeishuRuntime();
  
  // Get account config if specified
  let accountConfig: FeishuAccountConfig | undefined;
  if (accountId) {
    const accounts = (cfg.channels?.feishu as Record<string, FeishuAccountConfig> | undefined);
    accountConfig = accounts?.[accountId];
  }
  
  // Account-level config takes precedence
  const voiceReply = accountConfig?.voiceReply ?? (cfg.channels?.feishu as Record<string, unknown>)?.voiceReply as VoiceReplyConfig | undefined;
  
  return voiceReply;
}

export async function transcribeAudio(
  audioPath: string,
  config?: VoiceReplyConfig["whisper"],
): Promise<VoiceTranscriptionResult> {
  const command = config?.command ?? "whisper";
  const model = config?.model ?? "base";
  const language = config?.language ?? "zh";
  const extraArgs = config?.args ?? [];
  
  try {
    const { exec } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execAsync = promisify(exec);
    
    const args = [
      "--model", model,
      "--language", language,
      "--no-timestamps",
      ...extraArgs,
      audioPath,
    ];
    
    const { stdout, stderr } = await execAsync(`${command} ${args.map(a => `"${a}"`).join(" ")}`);
    
    const transcript = stdout.trim();
    
    if (!transcript) {
      return {
        transcript: "",
        success: false,
        error: "Empty transcription result",
      };
    }
    
    return {
      transcript,
      success: true,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    return {
      transcript: "",
      success: false,
      error: errorMessage,
    };
  }
}

export function classifyContent(text: string): {
  needsSummary: boolean;
  summaryLength: number;
  contentType: "short" | "code" | "document" | "list";
} {
  if (text.length < 100) {
    return { needsSummary: false, summaryLength: 0, contentType: "short" };
  }
  
  const hasCode = /```[\s\S]*?```/.test(text);
  const hasList = /\n\d+\. |\n- /.test(text);
  const isDoc = /文档|说明|教程|指南|步骤|方法|安装|配置/i.test(text.slice(0, 300));
  
  if (hasCode) {
    return { needsSummary: true, summaryLength: 80, contentType: "code" };
  }
  if (isDoc || hasList) {
    return { needsSummary: true, summaryLength: 60, contentType: "document" };
  }
  if (text.length > 500) {
    return { needsSummary: true, summaryLength: 50, contentType: "list" };
  }
  
  return { needsSummary: false, summaryLength: 0, contentType: "short" };
}

export async function generateSummary(
  fullText: string,
  contentType: "short" | "code" | "document" | "list",
  maxLength: number,
): Promise<VoiceSummaryResult> {
  const core = getFeishuRuntime();
  
  try {
    const prompt = getSummaryPrompt(contentType, maxLength);
    
    const response = await core.languageModel.complete({
      prompt: `${prompt}\n\n内容:\n${fullText.slice(0, 3000)}`,
      maxTokens: maxLength + 20,
      temperature: 0.3,
    });
    
    const summary = response.text.trim();
    
    return {
      summary: summary.length > maxLength ? summary.slice(0, maxLength) + "..." : summary,
      needsFullText: fullText.length > 500,
    };
  } catch (err) {
    // If summary generation fails, return first N chars as fallback
    return {
      summary: fullText.slice(0, maxLength),
      needsFullText: fullText.length > maxLength,
    };
  }
}

function getSummaryPrompt(
  contentType: "short" | "code" | "document" | "list",
  maxLength: number,
): string {
  const base = `用一句话（不超过${maxLength}字）总结以下内容的核心要点。`;
  
  switch (contentType) {
    case "code":
      return `${base} 重点说明这个代码的功能和主要步骤。`;
    case "document":
      return `${base} 重点说明文档的主题和关键信息。`;
    case "list":
      return `${base} 列出最关键的1-2个要点。`;
    default:
      return base;
  }
}

export function isVoiceEnabled(
  cfg: ClawdbotConfig,
  accountId?: string,
): boolean {
  const voiceConfig = getVoiceReplyConfig(cfg, accountId);
  return voiceConfig?.enabled ?? false;
}

export function getVoiceMode(
  cfg: ClawdbotConfig,
  accountId?: string,
): "text" | "voice" | "smart" {
  const voiceConfig = getVoiceReplyConfig(cfg, accountId);
  return voiceConfig?.mode ?? "smart";
}

export function shouldSendVoiceReply(
  textLength: number,
  cfg: ClawdbotConfig,
  accountId?: string,
): boolean {
  const voiceConfig = getVoiceReplyConfig(cfg, accountId);
  
  if (!voiceConfig?.enabled) {
    return false;
  }
  
  const mode = voiceConfig.mode ?? "smart";
  
  if (mode === "text") {
    return false;
  }
  
  if (mode === "voice") {
    return true;
  }
  
  // smart mode: only voice for short messages
  const maxLength = voiceConfig.maxVoiceLength ?? 200;
  return textLength <= maxLength;
}
