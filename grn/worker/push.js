// Web Push for the GRN Chaser: tapping opens /grn. Sending code is shared by every app (shared/webpush.js, see there
// for what send / send.load / send.devices / send.cleanup do).
import { pushSender as sharedSender } from './webpush.js';
import { sbPublic } from './supabase.js';

export const pushSender = () => sharedSender(sbPublic, '/grn');
