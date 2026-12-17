import React from 'react';

// Walk case 21 (Owner 2026-11-10): the stop square sits in a box the size of the send icon (24 px), so the primary
// button keeps the send button's size and position and the square is centred in it.
export const ROUTE_C_PRIMARY_ICON_BOX_PX = 24;
export const ROUTE_C_STOP_SQUARE_PX = 12;

export function RouteCStopSquareIcon() {
  return (
    <span
      aria-hidden="true"
      data-oysterun-routec-stop-square-box="true"
      style={{
        width: ROUTE_C_PRIMARY_ICON_BOX_PX,
        height: ROUTE_C_PRIMARY_ICON_BOX_PX,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <span
        data-oysterun-routec-stop-square-icon="true"
        data-oysterun-clean-session-stop-square-icon="true"
        style={{
          width: ROUTE_C_STOP_SQUARE_PX,
          height: ROUTE_C_STOP_SQUARE_PX,
          borderRadius: 2,
          backgroundColor: 'currentColor',
          display: 'inline-block',
        }}
      />
    </span>
  );
}
