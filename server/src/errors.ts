export type ShareMode = "private" | "link";
export type ShareRole = "view" | "comment" | "edit";

export class ArtifactError extends Error {
  status: number;
  /** Extra fields for the JSON error body, such as the blocks a conflict was on. */
  details?: Record<string, unknown>;
  constructor(message: string, status = 400, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export class NotFoundError extends ArtifactError {
  constructor(message: string) {
    super(message, 404);
  }
}

export class ForbiddenError extends ArtifactError {
  constructor(message: string) {
    super(message, 403);
  }
}

export class ConflictError extends ArtifactError {
  constructor(message: string) {
    super(message, 409);
  }
}

export class InvalidError extends ArtifactError {
  constructor(message: string) {
    super(message, 422);
  }
}
