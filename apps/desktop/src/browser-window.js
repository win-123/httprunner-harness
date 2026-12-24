const normalizeBrowserAddress = value => window.httprunnerBrowser.normalizeAddress(value);

const page = document.getElementById("page");
const address = document.getElementById("address");
const status = document.getElementById("status");
const back = document.getElementById("back");
const forward = document.getElementById("forward");

function updateButtons() {
  back.disabled = !page.canGoBack();
  forward.disabled = !page.canGoForward();
}

document.getElementById("navigate").addEventListener("submit", event => {
  event.preventDefault();
  try {
    const target = normalizeBrowserAddress(address.value);
    address.value = target;
    status.textContent = "正在打开 " + target;
    page.loadURL(target);
  } catch (error) {
    status.textContent = error.message;
  }
});
back.addEventListener("click", () => { if (page.canGoBack()) page.goBack(); });
forward.addEventListener("click", () => { if (page.canGoForward()) page.goForward(); });
document.getElementById("reload").addEventListener("click", () => page.reload());
page.addEventListener("did-start-loading", () => { status.textContent = "正在加载网页…"; updateButtons(); });
page.addEventListener("did-stop-loading", () => { status.textContent = "网页加载完成"; updateButtons(); });
page.addEventListener("did-navigate", event => { address.value = event.url; updateButtons(); });
page.addEventListener("did-navigate-in-page", event => { address.value = event.url; updateButtons(); });
page.addEventListener("page-title-updated", event => { document.title = "HttpRunner Harness - " + event.title; });
page.addEventListener("did-fail-load", event => {
  if (event.errorCode !== -3) status.textContent = "网页加载失败：" + event.errorDescription;
  updateButtons();
});
function allowWebNavigation(event) {
  try {
    const url = new URL(event.url);
    if (!["http:", "https:"].includes(url.protocol)) event.preventDefault();
  } catch { event.preventDefault(); }
}
page.addEventListener("will-navigate", allowWebNavigation);
page.addEventListener("will-redirect", allowWebNavigation);
page.addEventListener("dom-ready", updateButtons);
address.value = page.getAttribute("src");
