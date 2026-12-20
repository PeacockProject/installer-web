import React from "react";
import { Btn, ErrorDetails, WaitingIndicator } from "./shared.jsx";
import { unlockGuideFor } from "./adbWalkthroughs.js";
import { findCatalogDevice, DOCS_URL } from "./catalogMatch.js";
import InlineText from "./InlineText.jsx";
import { rebootAndroid } from "./usb.js";
export default function AdbDeviceCard({
  device: st,
  catalogDevices,
  catalogLoaded,
  catalogError,
  onRefreshCatalog,
}) {
  const dev = findCatalogDevice(st, catalogDevices);
  const supported = dev?.flashMethod?.startsWith("fastboot");
  const wrongTarget = !!dev && !supported;
  const catalogLoading = !catalogLoaded;
  const guide = unlockGuideFor(st);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  if (catalogError) {
    return (
      <section className="section">
        <div className="section-head">
          <div>
            <div className="title-row">
              <h2 className="section-title">Can&apos;t check this phone yet</h2>
              <span className="badge err">Offline</span>
            </div>
            <p className="prose">
              The phone is connected, but Peacock couldn&apos;t load the signed
              device list. Check your internet connection and try again.
            </p>
            <ErrorDetails text={catalogError} />
          </div>
          <div className="section-actions">
            {onRefreshCatalog && (
              <Btn variant="secondary" onClick={onRefreshCatalog}>
                Try again
              </Btn>
            )}
          </div>
        </div>
      </section>
    );
  }

  if (catalogLoading) {
    return (
      <section className="section">
        <div className="section-head">
          <div>
            <p className="prose">Checking whether this phone is supported.</p>
          </div>
        </div>
        <div className="wait-box">
          <WaitingIndicator label="Loading the device list" />
        </div>
      </section>
    );
  }

  if (!supported || wrongTarget) {
    return (
      <section className="section">
        <div className="section-head">
          <div>
            <div className="title-row">
              <h2 className="section-title">
                This phone isn&apos;t supported yet
              </h2>
              <span className="badge warn">Unsupported</span>
            </div>
            <p className="prose">
              {wrongTarget
                ? "This model needs a flashing method unavailable in the web installer."
                : `Peacock couldn't find ${st.model || "this phone"} in the signed device list, so there is no recovery image to install on it.`}
            </p>
          </div>
        </div>
        <div className="split">
          <div>
            <ul className="notes">
              <li>
                Only phones in the signed PeacockOS device list can receive a
                verified PRP recovery image.
              </li>
              <li>
                Check the supported devices page, or refresh the list in case
                this phone was added recently.
              </li>
            </ul>
          </div>
          <aside className="side-box">
            <div className="actions">
              <a
                className="doclink"
                href={DOCS_URL}
                target="_blank"
                rel="noreferrer"
              >
                Supported devices and recovery docs
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
              {onRefreshCatalog && (
                <Btn variant="secondary" onClick={onRefreshCatalog}>
                  Refresh device list
                </Btn>
              )}
            </div>
          </aside>
        </div>
      </section>
    );
  }

  return (
    <section className="section">
      <h2 className="section-title">Restart in fastboot</h2>
      <p className="prose">
        Select the phone again after it restarts. Peacock will check the
        bootloader before offering to flash MinKernel.
      </p>
      {st.unlock === "locked" && (
        <>
          <p className="prose">
            Unlocking the bootloader erases all phone data. Back up your files
            first.
          </p>
          <ol className="steps">
            {guide.steps.map((step, i) => (
              <li key={i}>
                <span className="step-n">{i + 1}</span>
                <span>
                  <InlineText text={step} />
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
      <div className="actions">
        <Btn
          variant="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await rebootAndroid();
            } catch (e) {
              setError(e.message);
              setBusy(false);
            }
          }}
        >
          Restart in fastboot
        </Btn>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
