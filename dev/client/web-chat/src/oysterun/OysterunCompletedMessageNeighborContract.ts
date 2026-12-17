import {
  assertCompletedMessageNeighborsResponse,
  buildCompletedMessageNeighborsResponse,
} from '../../../connectivity/completed-message-neighbor-contract.mjs';

export { buildCompletedMessageNeighborsResponse };
export const assertOysterunCompletedMessageNeighborsResponse =
  assertCompletedMessageNeighborsResponse;

export type OysterunCompletedMessageNeighborsResponse = ReturnType<
  typeof assertCompletedMessageNeighborsResponse
>;
export type OysterunCompletedMessageNeighborEvent = NonNullable<
  OysterunCompletedMessageNeighborsResponse['previous']
>;
