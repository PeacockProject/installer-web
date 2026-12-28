export class USBTimeout extends Error {}

export async function timed(
  operation,
  stage,
  hint = "Restart the phone in fastboot with the USB cable connected and select it again.",
  ms = 8000,
) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new USBTimeout(stage + " timed out. " + hint)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
