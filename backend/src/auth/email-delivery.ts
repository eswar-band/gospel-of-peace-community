import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { EmailDelivery } from "./auth-service.js";

export function createSesEmailDelivery(region: string, fromAddress: string): EmailDelivery {
  const client = new SESv2Client({ region });
  return {
    async sendVerificationEmail({ email, verificationUrl }) {
      await client.send(new SendEmailCommand({
        FromEmailAddress: fromAddress,
        Destination: { ToAddresses: [email] },
        Content: { Simple: {
          Subject: { Data: "Verify your Gospel of Peace account", Charset: "UTF-8" },
          Body: {
            Text: { Data: `Verify your email address: ${verificationUrl}\nThis link expires in 24 hours.`, Charset: "UTF-8" },
            Html: { Data: `<p>Verify your email address:</p><p><a href="${verificationUrl}">Verify email</a></p><p>This link expires in 24 hours.</p>`, Charset: "UTF-8" }
          }
        } }
      }));
    },
    async sendMfaResetAlert({ email, resetAt }) {
      await client.send(new SendEmailCommand({
        FromEmailAddress: fromAddress,
        Destination: { ToAddresses: [email] },
        Content: { Simple: {
          Subject: { Data: "Security alert: Super Admin MFA reset", Charset: "UTF-8" },
          Body: {
            Text: { Data: `An authorized platform administrator reset the multi-factor authentication (MFA) factor for your Gospel of Peace Super Admin account at ${resetAt} UTC. All active sessions were revoked. Sign in again and enroll a new authenticator before platform access is restored. If you did not expect this change, contact the platform security operator immediately.`, Charset: "UTF-8" },
            Html: { Data: `<p>An authorized platform administrator reset the multi-factor authentication (MFA) factor for your Gospel of Peace Super Admin account at ${resetAt} UTC.</p><p>All active sessions were revoked. Sign in again and enroll a new authenticator before platform access is restored.</p><p>If you did not expect this change, contact the platform security operator immediately.</p>`, Charset: "UTF-8" }
          }
        } }
      }));
    },
    async sendLoginSecurityAlert({ email, lockedUntil }) {
      await client.send(new SendEmailCommand({
        FromEmailAddress: fromAddress,
        Destination: { ToAddresses: [email] },
        Content: { Simple: {
          Subject: { Data: "Security alert: sign-in temporarily locked", Charset: "UTF-8" },
          Body: {
            Text: { Data: `We temporarily locked sign-in to your Gospel of Peace account after repeated unsuccessful attempts. The lock expires at ${lockedUntil} UTC. If this was not you, reset your password and contact platform support.`, Charset: "UTF-8" },
            Html: { Data: `<p>We temporarily locked sign-in to your Gospel of Peace account after repeated unsuccessful attempts.</p><p>The lock expires at ${lockedUntil} UTC.</p><p>If this was not you, reset your password and contact platform support.</p>`, Charset: "UTF-8" }
          }
        } }
      }));
    },
    async sendPasswordResetEmail({ email, resetUrl }) {
      await client.send(new SendEmailCommand({
        FromEmailAddress: fromAddress,
        Destination: { ToAddresses: [email] },
        Content: { Simple: {
          Subject: { Data: "Reset your Gospel of Peace password", Charset: "UTF-8" },
          Body: {
            Text: { Data: `Reset your password: ${resetUrl}\nThis link expires in 30 minutes.`, Charset: "UTF-8" },
            Html: { Data: `<p>Reset your password:</p><p><a href="${resetUrl}">Reset password</a></p><p>This link expires in 30 minutes.</p>`, Charset: "UTF-8" }
          }
        } }
      }));
    }
  };
}
