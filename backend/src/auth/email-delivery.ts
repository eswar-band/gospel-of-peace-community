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
