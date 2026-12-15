import { z } from "zod";
import { excludedDomains } from "../../lib/source-policy.ts";
import { SYSTEM_PROMPT } from "./prompts.ts";

export const DEFAULT_MODEL = "gemini-3.5-flash-lite";
export const hitSchema = z.object({ url: z.string().max(2048), title: z.string().max(300).default("") });
export type Hit = z.infer<typeof hitSchema>;
export type Providers = {
  ask<T>(prompt: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, signal: AbortSignal, tokens?: number): Promise<T>;
  onUsage?: (tokens: number) => void;
  search(query: string, signal: AbortSignal, domains?: string[]): Promise<Hit[]>;
};

export class AppError extends Error {}
export class ModelUnavailableError extends AppError {}

// Local desktop guard for the configured free-tier Flash Lite models.
// Other processes using the same Google project are invisible here.
export function createRequestWindow(){
  const attempts=new Map<string,number[]>();
  return (model:string,now=Date.now())=>{
    if(!/^gemini-3\.[15]-flash-lite$/.test(model))return;
    const recent=(attempts.get(model)??[]).filter(t=>now-t<60000);
    attempts.set(model,recent);
    if(recent.length>=15)return {used:recent.length,wait:Math.ceil((60000+recent[0]-now)/1000)};
    recent.push(now);
    return {used:recent.length,wait:0};
  };
}

function statusError(service: string, status: number) {
  if(service==="Gemini" && status===429)return new AppError("Gemini 사용 한도에 도달했어요(429). 프로젝트의 분당 요청 수, 토큰 수와 일일 한도를 확인해 주세요.");
  if(service==="Gemini" && status===503)return new AppError("Gemini 서버가 일시적으로 응답하지 않아요(503). 잠시 후 다시 시도해 주세요.");
  if ([429, 432, 433, 434].includes(status)) return new AppError(`${service} 사용 한도에 도달했어요. 한도가 다시 열리면 시도해 주세요.`);
  if ([401, 403].includes(status)) return new AppError(`${service} API 키와 프로젝트 설정을 확인해 주세요.`);
  if (status >= 500) return new AppError(`${service}가 일시적으로 응답하지 않아요. 잠시 후 다시 시도해 주세요.`);
  if (status === 404 && service === "Gemini") return new AppError("설정한 Gemini 모델을 찾을 수 없어요. 모델 이름을 확인해 주세요.");
  return new AppError(`${service} 요청이 처리되지 않았어요. API 설정을 확인해 주세요.`);
}

async function providerRequest(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal, service: string) {
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)]) });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new AppError(`${service}에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.`);
  }
  if (!response.ok) throw statusError(service, response.status);
  return response.json();
}

export function createProviders(settings: { gemini: string; tavily: string; model: string }): Providers {
  return {
    async ask<T>(prompt: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, signal: AbortSignal, tokens = 2_200) {
      const data = await providerRequest(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.model)}:generateContent`, { "x-goog-api-key": settings.gemini }, {
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", maxOutputTokens: tokens, temperature: 0.2 },
      }, signal, "Gemini").catch(error => {
        signal.throwIfAborted();
        if (error instanceof AppError) throw new ModelUnavailableError(error.message);
        if (error instanceof SyntaxError) throw new ModelUnavailableError("AI 응답 형식을 확인할 수 없어요.");
        throw error;
      });
      const tokensUsed = data?.usageMetadata?.totalTokenCount;
      if (Number.isSafeInteger(tokensUsed) && tokensUsed > 0) this.onUsage?.(tokensUsed);
      const parts: Array<{ text?: string; thought?: boolean }> = data?.candidates?.[0]?.content?.parts ?? [];
      try {
        const result = schema.safeParse(JSON.parse(parts.filter(part => !part.thought).map(part => part.text ?? "").join("")));
        if (result.success) return result.data;
      } catch { /* Report invalid output consistently. */ }
      throw new ModelUnavailableError("AI 응답 형식을 확인할 수 없어서 이번 조사를 중단했어요.");
    },
    async search(query, signal, domains) {
      const data = await providerRequest("https://api.tavily.com/search", { Authorization: `Bearer ${settings.tavily}` }, {
        query, search_depth: "basic", max_results: 10, include_answer: false, include_raw_content: false, auto_parameters: false,
        ...(domains?.length ? { include_domains: domains } : { exclude_domains: excludedDomains }),
      }, signal, "Tavily");
      if (!Array.isArray(data?.results)) return [];
      return data.results.flatMap((item: unknown) => {
        const found = hitSchema.safeParse(item);
        return found.success ? [found.data] : [];
      });
    },
  };
}
