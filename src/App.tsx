import { Component, ErrorInfo, FormEvent, lazy, ReactNode, Suspense, useEffect, useState } from "react";
import { RefreshCw, Shield, Sparkles } from "lucide-react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { Me } from "./types/api";
import { api } from "./api/client";
import { Field } from "./components/UI";

const AdminApp = lazy(() => import("./AdminApp").then((m) => ({ default: m.AdminApp })));
const ParentApp = lazy(() => import("./ParentApp").then((m) => ({ default: m.ParentApp })));
const ChildApp = lazy(() => import("./ChildApp").then((m) => ({ default: m.ChildApp })));

class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; message: string }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || "页面加载异常" };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("AppErrorBoundary caught error:", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="login-shell">
          <section className="panel" style={{ maxWidth: 420, margin: "4rem auto", textAlign: "center" }}>
            <h2>页面遇到了一点问题</h2>
            <p className="muted">可能是版本已更新或网络中断，点击下方按钮重新加载即可恢复。</p>
            {this.state.message && <small className="muted" style={{ display: "block", marginBottom: "1rem" }}>{this.state.message}</small>}
            <button type="button" className="primary" onClick={() => window.location.reload()}>
              <RefreshCw size={16} />
              重新加载页面
            </button>
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}

function Login({ onDone }: { onDone: (nextMe?: Me) => Promise<void> | void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setError("");
    setSubmitting(true);
    try {
      await api("/auth/login", { method: "POST", body: JSON.stringify({ username, password, rememberMe }) });
      const verified = await api<Me>("/auth/me");
      if (!verified) {
        setError("账号密码已验证，但浏览器未保留登录会话（Cookie）。请检查浏览器 Cookie 限制，或确认反向代理正确透传了 Set-Cookie 与协议头。");
        return;
      }
      await onDone(verified);
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-hero">
        <div className="brand-mark">
          <Sparkles />
        </div>
        <h1>儿童任务打卡</h1>
        <p>任务、积分、奖励和成就都在一个清晰的家庭激励面板里。</p>
      </section>
      <form className="login-panel" onSubmit={submit}>
        <h2>登录</h2>
        <Field label="账号">
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" />
        </Field>
        <Field label="密码">
          <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" autoComplete="current-password" />
        </Field>
        <label className="remember-login">
          <input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} />
          <span>记住我</span>
        </label>
        <small className="muted">不勾选时保持登录 180 天；勾选后约 10 年，并在访问时自动续期。共享设备请主动退出。</small>
        {error && <div className="error">{error}</div>}
        <button className="primary" type="submit" disabled={submitting}>
          <Shield size={18} />
          {submitting ? "登录中..." : "进入系统"}
        </button>
      </form>
    </main>
  );
}

function AppShell({ children }: { children: ReactNode }) {
  return (
    <AppErrorBoundary>
      <Suspense fallback={<div className="loading">加载中...</div>}>{children}</Suspense>
    </AppErrorBoundary>
  );
}

function App() {
  const [me, setMe] = useState<Me>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  async function loadMe(nextMe?: Me) {
    if (nextMe) {
      setMe(nextMe);
      setLoadError("");
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError("");
    try {
      setMe(await api<Me>("/auth/me"));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "无法连接到服务器");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void loadMe();
    function onUnauthorized() {
      setLoadError("");
      setMe(null);
    }
    window.addEventListener("app:unauthorized", onUnauthorized);
    return () => window.removeEventListener("app:unauthorized", onUnauthorized);
  }, []);
  if (loading) return <div className="loading">加载中...</div>;
  if (loadError && !me) {
    return (
      <main className="login-shell">
        <section className="panel" style={{ maxWidth: 420, margin: "4rem auto", textAlign: "center" }}>
          <h2>暂时无法连接到服务器</h2>
          <p className="muted">登录状态不会被主动清除，请检查网络或服务状态后重试。</p>
          <small className="muted" style={{ display: "block", marginBottom: "1rem" }}>{loadError}</small>
          <button type="button" className="primary" onClick={() => void loadMe()}>
            <RefreshCw size={16} />
            重试连接
          </button>
        </section>
      </main>
    );
  }
  if (!me) return <Login onDone={loadMe} />;
  return (
    <AppShell>
      {me.role === "admin" && <AdminApp me={me} refresh={loadMe} />}
      {(me.role === "parent" || me.role === "parent_delegate") && <ParentApp key={me.id} me={me} refresh={loadMe} />}
      {me.role === "child" && <ChildApp key={me.id} me={me} refresh={loadMe} />}
    </AppShell>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
