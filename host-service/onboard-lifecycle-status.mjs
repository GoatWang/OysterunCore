function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function resolveOnboardLifecycleObservation(payload, expectedOperationId) {
  const operation =
    payload?.update_operation && typeof payload.update_operation === "object"
      ? payload.update_operation
      : payload?.operation && typeof payload.operation === "object"
        ? payload.operation
        : null;
  const operationId = normalizeString(
    operation?.operation_id || payload?.operation_id
  );
  if (operationId && operationId !== expectedOperationId) {
    throw new Error(
      `another lifecycle operation replaced ${expectedOperationId}: ${operationId}`
    );
  }
  return {
    operation_id: operationId,
    status:
      normalizeString(operation?.status) ||
      normalizeString(payload?.operation_status) ||
      normalizeString(payload?.status) ||
      "unknown",
  };
}
