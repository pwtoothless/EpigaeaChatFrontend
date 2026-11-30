// Image sending, URL detection, privacy-safe loading, and lightbox support for Epigaea

window.EpigaeaImages = (function () {
    const TRUSTED_DOMAINS_KEY = 'epigaea_trusted_image_domains';
    const DATA_IMAGE_REGEX = /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;
    const ALLOWED_MIME_TYPES = new Set([
        'image/png',
        'image/jpeg',
        'image/gif',
        'image/webp',
        'image/avif'
    ]);

    const MAX_DIMENSION = 1280;
    const MAX_GIF_BYTES = 1.5 * 1024 * 1024;
    const MAX_DATA_URL_LENGTH = 1200000;

    const KNOWN_IMAGE_HOSTS = new Set([
        'i.imgur.com',
        'i.redd.it',
        'preview.redd.it',
        'media.giphy.com',
        'i.giphy.com',
        'media.tenor.com',
        'c.tenor.com',
        'images.unsplash.com',
        'pbs.twimg.com',
        'lh3.googleusercontent.com',
        'avatars.githubusercontent.com',
        'raw.githubusercontent.com',
        'cdn.discordapp.com',
        'media.discordapp.net'
    ]);

    let stagedImage = null; // { dataUrl, name, sizeLabel }
    let notifyFn = () => {};

    function getTrustedDomains() {
        try {
            const raw = localStorage.getItem(TRUSTED_DOMAINS_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return new Set(Array.isArray(parsed) ? parsed.map(d => String(d).toLowerCase()) : []);
        } catch {
            return new Set();
        }
    }

    function saveTrustedDomains(domainSet) {
        try {
            localStorage.setItem(TRUSTED_DOMAINS_KEY, JSON.stringify(Array.from(domainSet)));
        } catch {
            // Ignore storage quota errors
        }
    }

    function isDomainTrusted(hostname) {
        if (!hostname) return false;
        const lower = hostname.toLowerCase();
        return getTrustedDomains().has(lower);
    }

    function trustDomain(hostname) {
        if (!hostname) return;
        const domains = getTrustedDomains();
        domains.add(hostname.toLowerCase());
        saveTrustedDomains(domains);
    }

    function untrustDomain(hostname) {
        if (!hostname) return;
        const domains = getTrustedDomains();
        domains.delete(hostname.toLowerCase());
        saveTrustedDomains(domains);
    }

    function isDataImage(text) {
        return typeof text === 'string' && DATA_IMAGE_REGEX.test(text.trim());
    }

    function isFirstPartyUploadPath(pathname) {
        return typeof pathname === 'string' && /^\/api\/uploads\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|gif|webp|avif)$/i.test(pathname);
    }

    function resolveUploadUrl(text, apiBase) {
        if (typeof text !== 'string') return null;
        const trimmed = text.trim();
        if (isFirstPartyUploadPath(trimmed)) {
            const base = (apiBase || '').replace(/\/+$/, '');
            return base ? `${base}${trimmed}` : trimmed;
        }
        const parsed = parseHttpUrl(trimmed);
        if (!parsed || !isFirstPartyUploadPath(parsed.pathname)) return null;
        if (apiBase) {
            try {
                const baseOrigin = new URL(apiBase).origin;
                if (parsed.origin === baseOrigin) return parsed.href;
            } catch {
                // Ignore invalid apiBase
            }
        } else if (typeof window !== 'undefined' && window.location && parsed.origin === window.location.origin) {
            return parsed.href;
        }
        return null;
    }

    async function uploadStagedImage(apiBase, token) {
        if (!stagedImage) return null;
        const base = (apiBase || '').replace(/\/+$/, '');
        const endpoint = `${base}/api/upload`;

        try {
            const resp = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token || ''}`
                },
                body: JSON.stringify({ dataUrl: stagedImage.dataUrl })
            });

            if (resp.status === 404 || resp.status === 405) {
                // Older backend without /api/upload: fall back to inline data URI
                return stagedImage.dataUrl;
            }

            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.success || !data.url) {
                throw new Error(data.message || `Upload failed (${resp.status})`);
            }
            return base ? `${base}${data.url}` : data.url;
        } catch (err) {
            // If network/endpoint unavailable on legacy backend, don't silently swallow auth/size errors
            if (err && /Upload failed/.test(err.message)) {
                throw err;
            }
            return stagedImage.dataUrl;
        }
    }

    function parseHttpUrl(text) {
        if (typeof text !== 'string') return null;
        const trimmed = text.trim();
        if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
            return parsed;
        } catch {
            return null;
        }
    }

    function isLikelyImageUrl(parsedUrl) {
        if (!parsedUrl) return false;
        const pathname = parsedUrl.pathname.toLowerCase();

        // Extension anywhere in path segment (handles /photo.jpg, /photo.png:large, /photo.webp/revision/latest)
        if (/\.(jpeg|jpg|gif|png|webp|avif|bmp|ico)(\b|[:/]|$)/i.test(pathname)) {
            return true;
        }

        // Format hints in query parameters (e.g. ?format=jpg, ?fm=webp, ?ext=png, ?f=png)
        const formatKeys = ['format', 'fm', 'ext', 'f', 'type'];
        for (const key of formatKeys) {
            const val = (parsedUrl.searchParams.get(key) || '').toLowerCase();
            if (/^(jpeg|jpg|gif|png|webp|avif)$/.test(val)) {
                return true;
            }
        }

        // Known image CDNs that often omit file extensions
        if (KNOWN_IMAGE_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
            return true;
        }

        return false;
    }

    function formatBytes(bytes) {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    function readFileAsDataUrl(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Failed to read image file'));
            reader.readAsDataURL(file);
        });
    }

    function compressImageFile(file) {
        return new Promise((resolve, reject) => {
            const objectUrl = URL.createObjectURL(file);
            const img = new Image();

            img.onload = () => {
                try {
                    let { width, height } = img;
                    if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
                        const scale = Math.min(MAX_DIMENSION / width, MAX_DIMENSION / height);
                        width = Math.max(1, Math.round(width * scale));
                        height = Math.max(1, Math.round(height * scale));
                    }

                    const canvas = document.createElement('canvas');
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) {
                        reject(new Error('Canvas unavailable'));
                        return;
                    }
                    ctx.drawImage(img, 0, 0, width, height);

                    const qualities = [0.85, 0.72, 0.58, 0.45];
                    let bestUrl = '';

                    for (const q of qualities) {
                        const webpUrl = canvas.toDataURL('image/webp', q);
                        const candidate = webpUrl.startsWith('data:image/webp')
                            ? webpUrl
                            : canvas.toDataURL('image/jpeg', q);
                        bestUrl = candidate;
                        if (candidate.length <= MAX_DATA_URL_LENGTH) {
                            break;
                        }
                    }

                    resolve({ dataUrl: bestUrl, width, height });
                } catch (err) {
                    reject(err);
                } finally {
                    URL.revokeObjectURL(objectUrl);
                }
            };

            img.onerror = () => {
                URL.revokeObjectURL(objectUrl);
                reject(new Error('Could not decode image file'));
            };

            img.src = objectUrl;
        });
    }

    async function stageImageFile(file) {
        if (!file) return;
        if (!ALLOWED_MIME_TYPES.has(file.type)) {
            notifyFn('Unsupported image format. Use PNG, JPEG, GIF, WebP, or AVIF.', true);
            return;
        }

        try {
            let dataUrl = '';
            let dimensions = '';

            if (file.type === 'image/gif' && file.size <= MAX_GIF_BYTES) {
                dataUrl = await readFileAsDataUrl(file);
            } else {
                const compressed = await compressImageFile(file);
                dataUrl = compressed.dataUrl;
                dimensions = `${compressed.width}×${compressed.height}`;
            }

            if (!isDataImage(dataUrl)) {
                notifyFn('Could not process image safely.', true);
                return;
            }

            if (dataUrl.length > MAX_DATA_URL_LENGTH) {
                notifyFn('Image is too large to send (even after compression).', true);
                return;
            }

            const approxBytes = Math.round((dataUrl.length * 3) / 4);
            const sizeLabel = dimensions
                ? `${dimensions} • ${formatBytes(approxBytes)}`
                : formatBytes(approxBytes);

            stagedImage = {
                dataUrl,
                name: file.name || 'Pasted image',
                sizeLabel
            };
            renderPreviewBar();
        } catch (err) {
            console.error('Image staging failed:', err);
            notifyFn(err.message || 'Failed to load image', true);
        }
    }

    function clearStagedImage() {
        stagedImage = null;
        const fileInput = document.getElementById('image-file-input');
        if (fileInput) fileInput.value = '';
        renderPreviewBar();
    }

    function getStagedImage() {
        return stagedImage;
    }

    function renderPreviewBar() {
        const bar = document.getElementById('image-preview-bar');
        if (!bar) return;

        if (!stagedImage) {
            bar.style.display = 'none';
            bar.innerHTML = '';
            return;
        }

        bar.style.display = 'flex';
        bar.innerHTML = '';

        const thumb = document.createElement('img');
        thumb.className = 'image-preview-thumb';
        thumb.src = stagedImage.dataUrl;
        thumb.alt = stagedImage.name;
        bar.appendChild(thumb);

        const meta = document.createElement('div');
        meta.className = 'image-preview-meta';
        const title = document.createElement('span');
        title.className = 'image-preview-name';
        title.textContent = stagedImage.name;
        const sub = document.createElement('span');
        sub.className = 'image-preview-size';
        sub.textContent = stagedImage.sizeLabel;
        meta.appendChild(title);
        meta.appendChild(sub);
        bar.appendChild(meta);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'image-preview-remove';
        removeBtn.title = 'Remove image';
        removeBtn.textContent = '×';
        removeBtn.addEventListener('click', clearStagedImage);
        bar.appendChild(removeBtn);
    }

    function openLightbox(src, altText) {
        const modal = document.getElementById('image-lightbox-modal');
        const img = document.getElementById('image-lightbox-img');
        if (!modal || !img) return;
        img.src = src;
        img.alt = altText || 'Image preview';
        modal.style.display = 'flex';
    }

    function closeLightbox() {
        const modal = document.getElementById('image-lightbox-modal');
        const img = document.getElementById('image-lightbox-img');
        if (modal) modal.style.display = 'none';
        if (img) img.src = '';
    }

    function createImageElement(src, isExternal, onErrorFallback) {
        const img = document.createElement('img');
        img.className = 'chat-image';
        img.loading = 'lazy';
        img.decoding = 'async';
        if (isExternal) {
            img.referrerPolicy = 'no-referrer';
        }
        img.src = src;
        img.addEventListener('click', () => openLightbox(src, 'Chat image'));
        if (onErrorFallback) {
            img.addEventListener('error', onErrorFallback, { once: true });
        }
        return img;
    }

    function createExternalImageGate(parsedUrl, container) {
        const hostname = parsedUrl.hostname;
        const isHttps = parsedUrl.protocol === 'https:';

        const card = document.createElement('div');
        card.className = 'external-image-gate';

        const info = document.createElement('div');
        info.className = 'external-image-info';
        info.textContent = isHttps
            ? `External image from ${hostname}`
            : `Insecure external image (HTTP) from ${hostname}`;
        card.appendChild(info);

        const urlLink = document.createElement('a');
        urlLink.className = 'external-image-url';
        urlLink.href = parsedUrl.href;
        urlLink.target = '_blank';
        urlLink.rel = 'noopener noreferrer';
        urlLink.textContent = parsedUrl.href;
        card.appendChild(urlLink);

        const actions = document.createElement('div');
        actions.className = 'external-image-actions';

        const loadBtn = document.createElement('button');
        loadBtn.type = 'button';
        loadBtn.className = 'mini-btn';
        loadBtn.textContent = 'Load Image';
        loadBtn.addEventListener('click', () => {
            loadExternalInto(parsedUrl, container, card);
        });
        actions.appendChild(loadBtn);

        if (isHttps) {
            const trustBtn = document.createElement('button');
            trustBtn.type = 'button';
            trustBtn.className = 'mini-btn trust-domain-btn';
            trustBtn.textContent = `Always Allow ${hostname}`;
            trustBtn.addEventListener('click', () => {
                trustDomain(hostname);
                notifyFn(`Trusted external images from ${hostname}`);
                loadExternalInto(parsedUrl, container, card);
            });
            actions.appendChild(trustBtn);
        }

        card.appendChild(actions);
        container.appendChild(card);
    }

    function loadExternalInto(parsedUrl, container, replaceEl) {
        const wrapper = document.createElement('div');
        wrapper.className = 'chat-image-wrapper';

        const img = createImageElement(parsedUrl.href, true, () => {
            wrapper.innerHTML = '';
            const fallback = document.createElement('div');
            fallback.className = 'external-image-error';
            fallback.textContent = 'Could not load URL as an image: ';
            const link = document.createElement('a');
            link.href = parsedUrl.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = parsedUrl.href;
            fallback.appendChild(link);
            wrapper.appendChild(fallback);
        });

        wrapper.appendChild(img);

        if (replaceEl && replaceEl.parentNode === container) {
            container.replaceChild(wrapper, replaceEl);
        } else {
            container.appendChild(wrapper);
        }
    }

    function appendTextWithMentions(bodyEl, text, currentUsername, msgDiv) {
        const mentionRegex = /@([a-zA-Z0-9_.-]+)/g;
        let lastIndex = 0;
        let match;
        let selfMentioned = false;

        while ((match = mentionRegex.exec(text)) !== null) {
            if (match.index > lastIndex) {
                bodyEl.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
            }
            const handle = match[1];
            const isSelf = (currentUsername && handle.toLowerCase() === currentUsername.toLowerCase())
                || handle.toLowerCase() === 'everyone'
                || handle.toLowerCase() === 'here';
            if (isSelf) selfMentioned = true;

            const span = document.createElement('span');
            span.className = isSelf ? 'mention mention-self' : 'mention';
            span.textContent = match[0];
            bodyEl.appendChild(span);

            lastIndex = match.index + match[0].length;
        }

        if (lastIndex < text.length) {
            bodyEl.appendChild(document.createTextNode(text.slice(lastIndex)));
        }

        if (selfMentioned && msgDiv) {
            msgDiv.classList.add('mention-highlight');
        }
    }

    function renderMessageContent(text, msgDiv, apiBase = '', currentUsername = '') {
        const trimmed = (text || '').trim();

        // 1. Safe embedded data:image/... URI (uploaded / pasted / dropped)
        if (isDataImage(trimmed)) {
            const img = createImageElement(trimmed, false, () => {
                img.alt = 'Failed to render image';
            });
            msgDiv.appendChild(img);
            return;
        }

        // 1b. First-party uploaded image (/api/uploads/<file>)
        const firstPartyUrl = resolveUploadUrl(trimmed, apiBase);
        if (firstPartyUrl) {
            const img = createImageElement(firstPartyUrl, false, () => {
                img.alt = 'Failed to load uploaded image';
            });
            msgDiv.appendChild(img);
            return;
        }

        // 2. Standalone http(s) URL
        const parsedUrl = parseHttpUrl(trimmed);
        if (parsedUrl) {
            const likelyImage = isLikelyImageUrl(parsedUrl);
            const trusted = parsedUrl.protocol === 'https:' && isDomainTrusted(parsedUrl.hostname);

            if (likelyImage && trusted) {
                loadExternalInto(parsedUrl, msgDiv, null);
                return;
            }

            if (likelyImage) {
                createExternalImageGate(parsedUrl, msgDiv);
                return;
            }

            // Extensionless / non-CDN URL: show clickable link + optional "Preview as image" button
            const body = document.createElement('div');
            body.className = 'chat-msg-body chat-link-row';

            const link = document.createElement('a');
            link.href = parsedUrl.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = trimmed;
            body.appendChild(link);

            const previewBtn = document.createElement('button');
            previewBtn.type = 'button';
            previewBtn.className = 'mini-btn preview-url-btn';
            previewBtn.title = 'Load this URL as an image';
            previewBtn.textContent = 'Load as Image';
            previewBtn.addEventListener('click', () => {
                loadExternalInto(parsedUrl, msgDiv, body);
            });
            body.appendChild(previewBtn);

            msgDiv.appendChild(body);
            return;
        }

        // 3. Plain text message (with @mention highlighting)
        const body = document.createElement('div');
        body.className = 'chat-msg-body';
        appendTextWithMentions(body, text, currentUsername, msgDiv);
        msgDiv.appendChild(body);
    }

    function init(options = {}) {
        if (typeof options.notify === 'function') {
            notifyFn = options.notify;
        }

        const fileInput = document.getElementById('image-file-input');
        const attachBtn = document.getElementById('attach-image-btn');
        const chatInput = document.getElementById('chat-input');
        const chatArea = document.querySelector('.chat-area');
        const lightboxModal = document.getElementById('image-lightbox-modal');

        if (attachBtn && fileInput) {
            attachBtn.addEventListener('click', () => fileInput.click());
            fileInput.addEventListener('change', () => {
                if (fileInput.files && fileInput.files[0]) {
                    stageImageFile(fileInput.files[0]);
                }
            });
        }

        if (chatInput) {
            chatInput.addEventListener('paste', (e) => {
                const items = e.clipboardData && e.clipboardData.items;
                if (!items) return;
                for (const item of items) {
                    if (item.type && item.type.startsWith('image/')) {
                        const file = item.getAsFile();
                        if (file) {
                            e.preventDefault();
                            stageImageFile(file);
                            break;
                        }
                    }
                }
            });
        }

        if (chatArea) {
            let dragCounter = 0;
            chatArea.addEventListener('dragenter', (e) => {
                if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
                    dragCounter++;
                    chatArea.classList.add('drag-over');
                }
            });
            chatArea.addEventListener('dragover', (e) => {
                if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
                    e.preventDefault();
                }
            });
            chatArea.addEventListener('dragleave', () => {
                dragCounter = Math.max(0, dragCounter - 1);
                if (dragCounter === 0) {
                    chatArea.classList.remove('drag-over');
                }
            });
            chatArea.addEventListener('drop', (e) => {
                dragCounter = 0;
                chatArea.classList.remove('drag-over');
                const files = e.dataTransfer && e.dataTransfer.files;
                if (files && files.length > 0) {
                    const imgFile = Array.from(files).find(f => f.type && f.type.startsWith('image/'));
                    if (imgFile) {
                        e.preventDefault();
                        stageImageFile(imgFile);
                    }
                }
            });
        }

        if (lightboxModal) {
            lightboxModal.addEventListener('click', (e) => {
                if (e.target === lightboxModal || e.target.id === 'image-lightbox-close') {
                    closeLightbox();
                }
            });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && lightboxModal.style.display !== 'none') {
                    closeLightbox();
                }
            });
        }
    }

    return {
        init,
        renderMessageContent,
        uploadStagedImage,
        resolveUploadUrl,
        getStagedImage,
        clearStagedImage,
        isDataImage,
        parseHttpUrl,
        isLikelyImageUrl,
        isDomainTrusted,
        trustDomain,
        untrustDomain,
        getTrustedDomains
    };
})();
