export type ShareMode = "private" | "link";
export type ShareRole = "view" | "comment" | "edit";

export class ArtifactError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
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
