import { VOICE_TRANSCRIPT } from '../buddyData';

export type InputKind = 'text' | 'voice';
export type Capture = { kind: InputKind; text: string };

export const voiceExample: Capture = { kind: 'voice', text: VOICE_TRANSCRIPT };
