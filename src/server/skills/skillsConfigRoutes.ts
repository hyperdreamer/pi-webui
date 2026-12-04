import type { FastifyInstance, FastifyReply } from "fastify";
import { createReplyDisconnectScope } from "../http/replyDisconnect.js";
import { SkillsConfigNotFoundError, SkillsConfigRequestError, type SkillsConfigService } from "./skillsConfigService.js";

/** Register daemon-owned skills management endpoints for a Pi agent profile. */
export function registerSkillsConfigRoutes(app: FastifyInstance, skills: SkillsConfigService, prefix = ""): void {
  app.get<{ Querystring: { cwd?: string } }>(`${prefix}/skills`, async (request, reply) => {
    const disconnect = createReplyDisconnectScope(reply);
    try {
      return await skills.list(request.query.cwd ?? "", disconnect.signal);
    } catch (error) {
      if (disconnect.signal.aborted || isAbortError(error)) return undefined;
      return await sendSkillsError(reply, error);
    } finally {
      disconnect.dispose();
    }
  });

  app.post<{ Body: unknown }>(`${prefix}/skills/catalog-generation`, async (request, reply) => {
    try {
      return await skills.acknowledgeCatalogInvalidation(request.body);
    } catch (error) {
      return sendSkillsError(reply, error);
    }
  });

  app.patch<{ Body: unknown }>(`${prefix}/skills`, async (request, reply) => {
    try {
      return await skills.toggle(request.body);
    } catch (error) {
      return sendSkillsError(reply, error);
    }
  });

  app.post<{ Body: unknown }>(`${prefix}/skills/search`, async (request, reply) => {
    try {
      return await skills.search(request.body);
    } catch (error) {
      return sendSkillsError(reply, error);
    }
  });

  app.post<{ Body: unknown }>(`${prefix}/skills/install`, async (request, reply) => {
    try {
      return await skills.install(request.body);
    } catch (error) {
      return sendSkillsError(reply, error);
    }
  });

  app.post<{ Body: unknown }>(`${prefix}/skills/check`, async (request, reply) => {
    try {
      return await skills.check(request.body);
    } catch (error) {
      return sendSkillsError(reply, error);
    }
  });

  app.post<{ Body: unknown }>(`${prefix}/skills/update`, async (request, reply) => {
    try {
      return await skills.update(request.body);
    } catch (error) {
      return sendSkillsError(reply, error);
    }
  });
}

function sendSkillsError(reply: FastifyReply, error: unknown): FastifyReply {
  const status = error instanceof SkillsConfigRequestError
    ? 400
    : error instanceof SkillsConfigNotFoundError
      ? 404
      : statusCode(error) ?? 500;
  const details = errorDetails(error);
  return reply.code(status).send({ error: errorMessage(error), ...details });
}

function statusCode(error: unknown): number | undefined {
  return isRecord(error) && typeof error["statusCode"] === "number" ? error["statusCode"] : undefined;
}

function errorDetails(error: unknown): { code?: string; retryable?: boolean } {
  if (!isRecord(error)) return {};
  return {
    ...(typeof error["code"] === "string" ? { code: error["code"] } : {}),
    ...(typeof error["retryable"] === "boolean" ? { retryable: error["retryable"] } : {}),
  };
}

function isAbortError(error: unknown): boolean {
  return isRecord(error) && error["name"] === "AbortError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
