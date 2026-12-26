import { Link } from "react-router-dom";
import { getLoginUrl, hasInviteCode, type User } from "../lib/api";
import ErrorText from "../components/ErrorText";
import Spinner from "../components/Spinner";
import ListsGrid from "../components/ListsGrid";
import InfoBanner from "../components/InfoBanner";
import PlayIcon from "../components/PlayIcon";
import { GITHUB_URL, LINKEDIN_URL } from "../lib/contactLinks";

type homePageProps = {
  user: User | null;
  error: string | null;
  loading: boolean;
  youtubeScopeMissing: boolean;
};

const buttonRowStyle = {
  display: "flex",
  flexWrap: "wrap",
  justifyContent: "center",
  gap: "0.75rem",
} as const;

function TryDemoButton() {
  // plain anchor, full page load remounts the app under the /demo basename
  return (
    <a
      href="/demo"
      className="button button-primary"
      style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}
    >
      <PlayIcon />
      Try the demo
    </a>
  );
}

export default function HomePage(props: homePageProps) {
  const { user, error, loading, youtubeScopeMissing } = props;
  const canLogin = hasInviteCode();
  const showLists = !loading && Boolean(user);

  return (
    <main>
      <h1>YT Catchup</h1>
      {/* 1rem bottom margin when the lists section follows, 4rem otherwise sets the footer gap */}
      <div style={{ margin: showLists ? "3rem 0 1rem" : "3rem 0 4rem" }}>
        <p style={{ fontSize: "1.5rem", fontWeight: 600, color: "var(--text-h)" }}>
          The subscriptions feed, fixed.
        </p>
        <p style={{ fontSize: "1.25rem", fontWeight: 500, color: "var(--accent)" }}>
          Stop scrolling. Start watching.
        </p>
        <p style={{ maxWidth: "34rem", margin: "1rem auto 0" }}>
          Every channel&apos;s latest video, queued round-robin. No algorithm, no more missing
          uploads you care about.
        </p>

        {loading && <Spinner label="Loading user..." />}

        {error && <ErrorText>{error}</ErrorText>}

        {youtubeScopeMissing && (
          // div carries the alert role, InfoBanner is shared and has none
          <div role="alert" style={{ maxWidth: "34rem", margin: "1.5rem auto 0" }}>
            <InfoBanner>
              YouTube access is needed to sign in. Log in again and tick the box that lets this app
              view your YouTube account.
            </InfoBanner>
          </div>
        )}

        {!loading && !user && canLogin && (
          <div style={{ marginTop: "2rem" }}>
            <p style={{ fontSize: "0.875rem", marginBottom: "1rem" }}>Just hit play.</p>
            <div style={buttonRowStyle}>
              <TryDemoButton />
              <a href={getLoginUrl()} className="button button-secondary">
                Login
              </a>
            </div>
          </div>
        )}

        {!loading && !user && !canLogin && (
          <div style={{ ...buttonRowStyle, marginTop: "2rem" }}>
            <TryDemoButton />
          </div>
        )}

        {!loading && !user && !canLogin && (
          <div style={{ marginTop: "2rem" }}>
            <p
              style={{
                fontSize: "1.25rem",
                fontWeight: 600,
                color: "var(--text)",
                marginBottom: "0.75rem",
              }}
            >
              This app requires an invite right now!
            </p>
            <p style={{ fontSize: "0.875rem" }}>
              Reach out if you&apos;d like access:{" "}
              <a href={GITHUB_URL} target="_blank" rel="noreferrer">
                GitHub
              </a>
              {" · "}
              <a href={LINKEDIN_URL} target="_blank" rel="noreferrer">
                LinkedIn
              </a>
            </p>
          </div>
        )}

        {!loading && user && (
          <div style={{ marginTop: "1.5rem" }}>
            <p style={{ fontSize: "0.875rem", marginBottom: "1rem" }}>
              Logged in as <strong>{user.email ?? "No email found"}</strong>
            </p>

            <Link
              to="/all"
              className="button button-primary"
              style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}
            >
              <PlayIcon />
              Watch all videos
            </Link>
          </div>
        )}
      </div>

      {showLists && <ListsGrid />}
    </main>
  );
}
