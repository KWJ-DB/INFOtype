// Wake the sleeping API the moment the page starts loading, so it is ready by the time the app asks for it.
try { fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' }).catch(function () {}); } catch (e) {}
