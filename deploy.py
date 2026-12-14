"""
VMM CRM - Deploy script
Run:  python deploy.py

Credentials via env vars (or edit the defaults below):
  VMM_HOST, VMM_PORT, VMM_USER, VMM_PASS
"""
import os, subprocess, paramiko

HOST       = os.environ.get("VMM_HOST", "45.114.142.171")
PORT       = int(os.environ.get("VMM_PORT", "2232"))
USER       = os.environ.get("VMM_USER", "root")
PASS       = os.environ.get("VMM_PASS", "")          # set VMM_PASS env var
REMOTE_DIR = "/var/www/html/crmvmm"
LOCAL_DIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dist")

# -- 1. Build -----------------------------------------------------------------
print("Building...")
result = subprocess.run(
    ["npx", "vite", "build", "--mode", "production-server"],
    cwd=os.path.dirname(os.path.abspath(__file__)),
    shell=True,
)
if result.returncode != 0:
    raise SystemExit("Build failed -- aborting deploy")
print("Build OK\n")

# -- 2. Connect ---------------------------------------------------------------
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(HOST, port=PORT, username=USER, password=PASS, timeout=30)

def run(cmd, timeout=120):
    _, stdout, stderr = ssh.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode(errors="replace")
    err = stderr.read().decode(errors="replace")
    if out.strip(): print(out.strip())
    if err.strip() and "Warning" not in err: print("ERR:", err.strip())
    return out

sftp = ssh.open_sftp()

# Back up index.html
ts = run("date +%Y%m%d-%H%M%S").strip()
run(f"cp {REMOTE_DIR}/index.html {REMOTE_DIR}/index.html.bak-{ts} 2>/dev/null || true")

# Upload index.html
sftp.put(os.path.join(LOCAL_DIST, "index.html"), f"{REMOTE_DIR}/index.html")
print("Uploaded: index.html")

# Upload all assets
assets_local = os.path.join(LOCAL_DIST, "assets")
for fname in sorted(os.listdir(assets_local)):
    sftp.put(os.path.join(assets_local, fname), f"{REMOTE_DIR}/assets/{fname}")
    print(f"  assets/{fname}")

# Upload other root-level HTML / svg
for fname in os.listdir(LOCAL_DIST):
    if fname.endswith(".html") and fname != "index.html":
        sftp.put(os.path.join(LOCAL_DIST, fname), f"{REMOTE_DIR}/{fname}")
        print(f"  {fname}")
    if fname == "favicon.svg":
        sftp.put(os.path.join(LOCAL_DIST, fname), f"{REMOTE_DIR}/{fname}")
        print(f"  {fname}")

sftp.close()

# -- 3. Fix permissions -------------------------------------------------------
# IMPORTANT: paramiko SFTP creates new files with root umask (600).
# Apache (www-data) cannot read 600 files -> 403 Forbidden -> white screen.
# Always chmod after every upload.
print("\nFixing permissions...")
run(f"chmod 644 {REMOTE_DIR}/index.html")
run(f"chmod -R 644 {REMOTE_DIR}/assets/ && chmod 755 {REMOTE_DIR}/assets/")
run(f"find {REMOTE_DIR} -maxdepth 1 \\( -name '*.html' -o -name '*.svg' \\) -exec chmod 644 {{}} +")
print("Permissions OK")

# -- 4. Verify ----------------------------------------------------------------
print("\nVerifying...")
run(f"ls -la {REMOTE_DIR}/assets/ | tail -4")
run("curl -s -o /dev/null -w 'index.html HTTP %{http_code}\n' https://crmvmm.openmindservices.in/")
js_name = run(f"grep -o 'assets/index-[A-Za-z0-9_]*.js' {REMOTE_DIR}/index.html").strip()
if js_name:
    run(f"curl -s -o /dev/null -w '{js_name} HTTP %{{http_code}}\n' https://crmvmm.openmindservices.in/{js_name}")

ssh.close()
print("\nDeploy complete.")
