import type { ToolDef } from './tools';

export interface ResponseItem {
  type: string;
  [k: string]: unknown;
}

export interface LlmResult {
  output: ResponseItem[];
  /** concatenated assistant text */
  text: string;
  functionCalls: { call_id: string; name: string; arguments: string }[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

export interface LlmClient {
  readonly mock: boolean;
  respond(opts: {
    model: string;
    instructions: string;
    input: ResponseItem[];
    tools?: ToolDef[];
  }): Promise<LlmResult>;
  json<T>(opts: {
    model: string;
    system: string;
    user: string;
    name: string;
    schema: Record<string, unknown>;
  }): Promise<T>;
}

/** Thin Responses API client (fetch). See https://platform.openai.com/docs/api-reference/responses */
export class OpenAILlm implements LlmClient {
  readonly mock = false;
  constructor(
    private apiKey: string,
    private baseUrl = 'https://api.openai.com/v1',
  ) {}

  private async post<T>(body: Record<string, unknown>): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`${this.baseUrl}/responses`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(45_000),
        });
        if (res.status === 429 || res.status >= 500)
          throw new Error(`OpenAI ${res.status}: ${await res.text()}`);
        if (!res.ok)
          throw Object.assign(new Error(`OpenAI ${res.status}: ${await res.text()}`), {
            fatal: true,
          });
        return (await res.json()) as T;
      } catch (err) {
        lastErr = err;
        if ((err as { fatal?: boolean }).fatal) throw err;
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
      }
    }
    throw lastErr;
  }

  async respond(opts: {
    model: string;
    instructions: string;
    input: ResponseItem[];
    tools?: ToolDef[];
  }): Promise<LlmResult> {
    const data = await this.post<{
      output: ResponseItem[];
      usage?: { input_tokens: number; output_tokens: number };
    }>({
      model: opts.model,
      instructions: opts.instructions,
      input: opts.input,
      tools: opts.tools?.map((t) => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
      store: false,
    });
    return parseOutput(data.output, data.usage);
  }

  async json<T>(opts: {
    model: string;
    system: string;
    user: string;
    name: string;
    schema: Record<string, unknown>;
  }): Promise<T> {
    const data = await this.post<{ output: ResponseItem[] }>({
      model: opts.model,
      instructions: opts.system,
      input: [{ role: 'user', content: opts.user }],
      text: { format: { type: 'json_schema', name: opts.name, schema: opts.schema, strict: true } },
      store: false,
    });
    const { text } = parseOutput(data.output);
    return JSON.parse(text) as T;
  }
}

export function parseOutput(
  output: ResponseItem[],
  usage?: { input_tokens?: number; output_tokens?: number },
): LlmResult {
  let text = '';
  const functionCalls: LlmResult['functionCalls'] = [];
  for (const item of output) {
    if (item.type === 'message') {
      for (const c of (item.content as { type: string; text?: string }[]) ?? [])
        if (c.type === 'output_text' && c.text) text += c.text;
    } else if (item.type === 'function_call') {
      functionCalls.push({
        call_id: item.call_id as string,
        name: item.name as string,
        arguments: (item.arguments as string) ?? '{}',
      });
    }
  }
  return { output, text: text.trim(), functionCalls, usage };
}

/** Mock LLM: only supports `json` via a caller-supplied heuristic (see postcall.ts). `respond` is not used in mock mode. */
export class MockLlm implements LlmClient {
  readonly mock = true;
  async respond(): Promise<LlmResult> {
    throw new Error('MockLlm.respond is not supported; use MockAssistantBrain');
  }
  async json<T>(): Promise<T> {
    throw new Error('MockLlm.json is not supported; postcall falls back to heuristics');
  }
}
