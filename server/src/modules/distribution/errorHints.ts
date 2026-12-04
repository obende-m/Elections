/** Plain-language next step for the provider error codes (Twilio, Resend) an admin is most likely to hit. */
const RESEND_HINTS: Record<string, string> = {
  validation_error: 'Resend refused the email. Usually the sending address is not on a domain verified in Resend, or the voter’s email address is invalid.',
  missing_required_field: 'Resend refused the email as incomplete. Check the organisation’s email settings (sending address).',
  restricted_api_key: 'The Resend API key is not allowed to send, or is no longer active. Create a new key in Resend and save it in Organisation profile > Email.',
  invalid_api_key: 'The Resend API key was rejected. Save a valid key in Organisation profile > Email.',
  daily_quota_exceeded: 'The email account reached its daily limit (Resend resets it at 00:00 UTC). Remaining voters are sent automatically after the reset.',
  monthly_quota_exceeded: 'The email account reached its monthly limit. Upgrade the Resend plan, or send by SMS/WhatsApp.',
  rate_limit_exceeded: 'Resend asked us to slow down. Retry the failed voters in a minute.',
};

export function providerErrorHint(channel: string, code: string | null): string {
  if (channel === 'EMAIL') return (code && RESEND_HINTS[code]) || 'The email was not sent. Check the organisation’s email settings and the voter’s address, then retry.';
  switch (code) {
    case '21654':
    case '63015':
    case '63016':
      return 'In the Sandbox, the recipient must have messaged the sandbox number in the last 24 hours. In production, the approved template must be used.';
    case '63003':
    case '63024':
      return 'The number may not be on WhatsApp. Send the link another way (Copy message).';
    case '21211':
    case '21614':
      return 'The phone number looks invalid or is not a mobile number. Check it under Edit details.';
    case '21408':
      return 'Twilio is not allowed to send to this country yet. Enable it in the Twilio Console > Messaging > Settings > Geo permissions.';
    case '21612':
      return 'Twilio cannot route this message from the configured sender. Check TWILIO_SMS_FROM (a name of up to 11 letters/digits).';
    case '21610':
      return 'This number has opted out of messages from this sender.';
    case '20003':
      return "The server's Twilio credentials were rejected. Check the TWILIO_* settings.";
    case '63007':
      return 'The WhatsApp sender number is not set up correctly (TWILIO_WHATSAPP_FROM).';
    default:
      return channel === 'SMS' ? 'Check the Twilio Console > Monitor > Logs > Messaging for details.' : 'Check the Twilio Console > Monitor > Logs for details.';
  }
}
