/** Does this text in the message box count as typing a message (so others see the dots)? Commands don't, except /me
 * once there's something after it: that's a message too. */
export const isTypingMessage = (text) => !!text && (!text.startsWith("/") || /^\/me\s+\S/i.test(text));
