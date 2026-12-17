// P492: what made the composer send, carried to the Host log with each message
// so the next "it sent by itself" report can be matched to its cause. Never
// carries message text.
export type OysterunSendSource = 'button' | 'enter' | 'mod_enter' | 'menu' | 'voice';

export type OysterunEnterDecision = {
  action: 'send' | 'newline';
  ios_app: boolean;
  hardware_keyboard: boolean;
  touch: boolean;
  submit_with_bare_enter: boolean;
  mod: boolean;
};

export function logOysterunEnterDecision(surface: string, decision: OysterunEnterDecision): void {
  console.info(`[oysterun-enter] ${surface} ${JSON.stringify(decision)}`);
}
