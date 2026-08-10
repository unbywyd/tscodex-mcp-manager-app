/**
 * AIAgent — генерация определений инструментов и ресурсов по описанию.
 *
 * Раньше класс заодно раздавал серверам LLM-прокси с токенами и считал их
 * расход. Убрано: прокси работал только с серверами, знающими про
 * MCP_AI_PROXY_URL — нашу собственную переменную, которой нет в спецификации
 * MCP. Публичные серверы о ней не знают, а писать под менеджер никто не станет.
 */

import OpenAI from 'openai';
import type { SecretStore } from '../stores/SecretStore';

export class AIAgent {
  private client: OpenAI | null = null;
  private defaultModel: string = '';
  private configured: boolean = false;

  constructor(private secretStore: SecretStore) {}

  /**
   * Check if AI Assistant is configured
   */
  isConfigured(): boolean {
    return this.configured;
  }

  /**
   * Get default model
   */
  getDefaultModel(): string {
    return this.defaultModel;
  }

  /**
   * Initialize AI Agent from stored config
   */
  async initialize(): Promise<boolean> {
    const apiKey = await this.secretStore.getAISecret('API_KEY');
    const baseUrl = await this.secretStore.getAISecret('BASE_URL');
    const model = await this.secretStore.getAISecret('DEFAULT_MODEL');

    if (!apiKey || !baseUrl || !model) {
      this.configured = false;
      this.client = null;
      this.defaultModel = '';
      return false;
    }

    this.client = new OpenAI({
      apiKey,
      baseURL: baseUrl,
    });
    this.defaultModel = model;
    this.configured = true;

    return true;
  }

  /**
   * Проверить, что ключ рабочий: один дешёвый запрос к провайдеру.
   */
  async verify(): Promise<{ success: boolean; error?: string }> {
    if (!this.client) {
      return { success: false, error: 'AI not configured' };
    }

    try {
      await this.client.chat.completions.create({
        model: this.defaultModel,
        messages: [{ role: 'user', content: 'Hi' }],
        max_tokens: 1,
      });
      return { success: true };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: message };
    }
  }

  // ============================================================================
  // AI Generation Methods (for MCP Tools form generation)
  // ============================================================================

  /**
   * Generate a tool definition from a natural language description
   * Uses OpenAI Structured Outputs for reliable JSON generation
   */
  async generateToolDefinition(prompt: string): Promise<{
    success: boolean;
    data?: {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
      executorType: 'static' | 'http' | 'function';
      executor: Record<string, unknown>;
    };
    error?: string;
  }> {
    if (!this.client || !this.configured) {
      return { success: false, error: 'AI not configured' };
    }

    const systemPrompt = `You create MCP tool definitions. Choose the best executor type:

EXECUTOR TYPES:
1. "static" - Fixed response content.
   Fields: content (string), contentType ("text"|"json"), editorMode ("text"|"markdown"|"html"|"json"|"javascript")

2. "http" - HTTP request to external API.
   Fields: method ("GET"|"POST"|"PUT"|"PATCH"|"DELETE"), url, headers (object), body (string)
   Placeholders: {{paramName}} for input params, {{SECRET_NAME}} for API keys

3. "function" - JavaScript async function for data processing.
   Field: code (string with async function body)
   Available context:
   - params: input parameters object
   - context.session.workspaceId: current workspace ID
   - context.session.projectRoot: project root path
   - context.session.clientType: client type (claude-code, cursor, etc.)
   - context.request.timestamp: request timestamp (Unix ms)
   - context.request.requestId: unique request ID
   - context.utils.fetch(url, options): HTTP fetch function
   - console.log(): logging

RULES:
- name: snake_case, starts with letter
- Prefer http for APIs, function for complex logic, static for constants`;

    // JSON Schema for structured output
    const toolSchema = {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string' as const,
          description: 'Tool name in snake_case (lowercase letters, numbers, underscores)',
        },
        description: {
          type: 'string' as const,
          description: 'Clear description of what the tool does',
        },
        inputSchema: {
          type: 'object' as const,
          description: 'JSON Schema for tool input parameters',
          additionalProperties: true,
        },
        executorType: {
          type: 'string' as const,
          enum: ['static', 'http', 'function'],
          description: 'Type of executor',
        },
        executor: {
          type: 'object' as const,
          description: 'Executor configuration. Only include fields for chosen executorType.',
          properties: {
            // static executor fields
            content: { type: 'string' as const, description: 'Static content (for static type)' },
            contentType: { type: 'string' as const, enum: ['text', 'json'], description: 'Content type (for static type)' },
            editorMode: { type: 'string' as const, enum: ['text', 'markdown', 'html', 'json', 'javascript'], description: 'Editor mode (for static type)' },
            // http executor fields
            method: { type: 'string' as const, enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], description: 'HTTP method (for http type)' },
            url: { type: 'string' as const, description: 'URL with {{param}} placeholders (for http type)' },
            headers: { type: 'object' as const, description: 'HTTP headers object (for http type)' },
            body: { type: 'string' as const, description: 'Request body (for http type)' },
            // function executor fields
            code: { type: 'string' as const, description: 'JavaScript async function code (for function type)' },
          },
        },
      },
      required: ['name', 'description', 'inputSchema', 'executorType', 'executor'],
    };

    try {
      const response = await this.client.chat.completions.create({
        model: this.defaultModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Create a tool for: ${prompt}` },
        ],
        temperature: 0.3,
        max_tokens: 2000,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'tool_definition',
            schema: toolSchema,
          },
        },
      });

      const content = response.choices[0]?.message?.content;
      if (!content) {
        return { success: false, error: 'No response from AI' };
      }

      const data = JSON.parse(content);
      return { success: true, data };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: `Failed to generate tool: ${message}` };
    }
  }

  /**
   * Generate a resource definition from a natural language description
   * Uses OpenAI Structured Outputs for reliable JSON generation
   */
  async generateResourceDefinition(prompt: string): Promise<{
    success: boolean;
    data?: {
      name: string;
      description: string;
      mimeType: string;
      executorType: 'static' | 'http' | 'function';
      executor: Record<string, unknown>;
    };
    error?: string;
  }> {
    if (!this.client || !this.configured) {
      return { success: false, error: 'AI not configured' };
    }

    const systemPrompt = `You create MCP resource definitions. Choose the best executor type:

EXECUTOR TYPES:
1. "static" - Fixed content for documentation, config, templates.
   Fields: content (string), contentType ("text"|"json"), editorMode ("text"|"markdown"|"html"|"json"|"javascript")

2. "http" - Fetch content from external URL.
   Fields: method ("GET"|"POST"|"PUT"|"PATCH"|"DELETE"), url, headers (object)
   Placeholders: {{SECRET_NAME}} for API keys

3. "function" - JavaScript async function for dynamic content generation.
   Field: code (string with async function body)
   Available context:
   - context.session.workspaceId: current workspace ID
   - context.session.projectRoot: project root path
   - context.session.clientType: client type (claude-code, cursor, etc.)
   - context.request.timestamp: request timestamp (Unix ms)
   - context.request.requestId: unique request ID
   - context.utils.fetch(url, options): HTTP fetch function
   - context.utils.log(message): logging function
   - console.log(): also available for logging

RULES:
- name: snake_case, starts with letter
- mimeType should match content: text/plain, text/markdown, text/html, application/json, application/xml`;

    // JSON Schema for structured output
    const resourceSchema = {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string' as const,
          description: 'Resource name in snake_case (lowercase letters, numbers, underscores)',
        },
        description: {
          type: 'string' as const,
          description: 'Clear description of what the resource provides',
        },
        mimeType: {
          type: 'string' as const,
          enum: ['text/plain', 'text/markdown', 'text/html', 'application/json', 'application/xml'],
          description: 'MIME type of the resource content',
        },
        executorType: {
          type: 'string' as const,
          enum: ['static', 'http', 'function'],
          description: 'Type of executor',
        },
        executor: {
          type: 'object' as const,
          description: 'Executor configuration. Only include fields for chosen executorType.',
          properties: {
            // static executor fields
            content: { type: 'string' as const, description: 'Static content (for static type)' },
            contentType: { type: 'string' as const, enum: ['text', 'json'], description: 'Content type (for static type)' },
            editorMode: { type: 'string' as const, enum: ['text', 'markdown', 'html', 'json', 'javascript'], description: 'Editor mode (for static type)' },
            // http executor fields
            method: { type: 'string' as const, enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], description: 'HTTP method (for http type)' },
            url: { type: 'string' as const, description: 'Request URL (for http type)' },
            headers: { type: 'object' as const, description: 'HTTP headers object (for http type)' },
            // function executor fields
            code: { type: 'string' as const, description: 'JavaScript async function code (for function type)' },
          },
        },
      },
      required: ['name', 'description', 'mimeType', 'executorType', 'executor'],
    };

    try {
      const response = await this.client.chat.completions.create({
        model: this.defaultModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Create a resource for: ${prompt}` },
        ],
        temperature: 0.3,
        max_tokens: 2000,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'resource_definition',
            schema: resourceSchema,
          },
        },
      });

      const content = response.choices[0]?.message?.content;
      if (!content) {
        return { success: false, error: 'No response from AI' };
      }

      const data = JSON.parse(content);
      return { success: true, data };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: `Failed to generate resource: ${message}` };
    }
  }

}
