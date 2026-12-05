import type { FastifyInstance, FastifyReply } from "fastify";
import type { PiPackageScope } from "../shared/apiTypes.js";
import { ActiveAgentProfileAccessError } from "./activeAgentProfileProvider.js";
import { PiPackageMutationUncoordinatedError, type PiPackageService } from "./piPackageService.js";
import { SkillCatalogReadBlockedError, SkillCatalogMutationUnknownError, SkillCatalogInvalidationOutboxPersistenceError } from "./skills/skillCatalogInvalidationOutbox.js";
import { normalizeRequestCwd } from "./workingDirectory.js";

class PiPackageRequestValidationError extends Error {}

export function registerPiPackageRoutes(app: FastifyInstance, service: PiPackageService, prefix = "/api"): void {
  const routePrefix = normalizeRoutePrefix(prefix);

  app.get<{ Querystring: { cwd?: unknown } }>(`${routePrefix}/pi-packages`, async (request, reply) => {
    try {
      return await service.list(requiredCwd(request.query.cwd));
    } catch (error) {
      return sendPiPackageError(reply, error);
    }
  });

  app.post<{ Body: unknown }>(`${routePrefix}/pi-packages/install`, async (request, reply) => {
    try {
      const body = parseRequiredSourceRequest(request.body);
      return await service.install(requiredCwd(body["cwd"]), parseRequiredSource(body["source"]));
    } catch (error) {
      return sendPiPackageError(reply, error);
    }
  });

  app.post<{ Body: unknown }>(`${routePrefix}/pi-packages/remove`, async (request, reply) => {
    try {
      const body = requireRequestObject(request.body);
      return await service.remove(requiredCwd(body["cwd"]), parseRequiredSource(body["source"]), parseOptionalScope(body["scope"]));
    } catch (error) {
      return sendPiPackageError(reply, error);
    }
  });

  app.post<{ Body: unknown }>(`${routePrefix}/pi-packages/update`, async (request, reply) => {
    try {
      const body = requireRequestObject(request.body);
      const cwd = requiredCwd(body["cwd"]);
      const source = body["source"] === undefined ? undefined : parseRequiredSource(body["source"]);
      return source === undefined ? await service.update(cwd) : await service.update(cwd, source);
    } catch (error) {
      return sendPiPackageError(reply, error);
    }
  });
}

function normalizeRoutePrefix(prefix: string): string {
  const normalized = prefix.replace(/\/+$/u, "");
  return normalized === "" ? "/api" : normalized;
}

function parseRequiredSourceRequest(body: unknown): Record<string, unknown> {
  const request = requireRequestObject(body);
  if (request["scope"] !== undefined || request["local"] !== undefined) {
    throw new PiPackageRequestValidationError("Pi package install scope is not supported; installs use Pi's default package location");
  }
  return request;
}

function parseRequiredSource(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new PiPackageRequestValidationError("Pi package source must be a non-empty string");
  return value.trim();
}

function requiredCwd(value: unknown): string {
  try {
    return normalizeRequestCwd(value);
  } catch (error) {
    throw new PiPackageRequestValidationError(errorMessage(error));
  }
}

function parseOptionalScope(value: unknown): PiPackageScope | undefined {
  if (value === undefined) return undefined;
  if (value !== "user" && value !== "project") throw new PiPackageRequestValidationError("Pi package scope must be \"user\" or \"project\"");
  return value;
}

function requireRequestObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new PiPackageRequestValidationError("Pi package request body must be an object");
  return value;
}

function sendPiPackageError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof SkillCatalogReadBlockedError) {
    return reply.code(error.statusCode).send({
      error: error.message,
      code: error.code,
      ...(error.mutationId === undefined ? {} : { mutationId: error.mutationId }),
      retryable: error.retryable,
    });
  }
  if (error instanceof SkillCatalogMutationUnknownError) {
    return reply.code(503).send({ error: error.message, code: error.code, mutationId: error.mutationId, retryable: error.retryable });
  }
  if (error instanceof PiPackageMutationUncoordinatedError || error instanceof SkillCatalogInvalidationOutboxPersistenceError) {
    return reply.code(503).send({ error: error.message, code: error.code, retryable: error.retryable });
  }
  const status = error instanceof PiPackageRequestValidationError
    ? 400
    : error instanceof ActiveAgentProfileAccessError
      ? 503
      : 500;
  return reply.code(status).send({ error: errorMessage(error) });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
