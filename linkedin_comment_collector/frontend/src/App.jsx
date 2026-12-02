import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Sparkles,
  Link as LinkIcon,
  Download,
  ChevronDown,
  FileDown,
  Users,
  Mail,
  Phone,
  MessageSquare,
  ExternalLink,
  Copy,
  Check,
  History,
  X,
  Layers,
  Pickaxe,
  LayoutGrid,
  List,
  CheckCircle2,
  Sun,
  Moon,
  Upload,
  FileSpreadsheet
} from 'lucide-react';

// Robust helper to extract and clean LinkedIn post URLs from text
const extractLinkedInUrls = (text) => {
  if (!text) return [];
  const pattern = /(?:https?:\/\/)?(?:www\.)?(?:linkedin\.com\/(?:posts|feed\/update|pulse)\/[^\s'"<>,;]+|lnkd.in\/[^\s'"<>,;]+)/gi;
  const matches = text.match(pattern) || [];
  const cleanList = [];
  const seen = new Set();
  for (let m of matches) {
    let clean = m.replace(/[.,;)>'"]+$/, '');
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      clean = 'https://' + clean;
    }
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      cleanList.push(clean);
    }
  }
  return cleanList;
};

const GENERIC_EMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.in', 'yahoo.co.in', 'ymail.com', 'rediffmail.com',
  'hotmail.com', 'outlook.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com',
  'proton.me', 'protonmail.com', 'zoho.com', 'zohomail.in', 'mail.com', 'gmx.com', 'gmx.net', 'yandex.com', 'fastmail.com'
];
const GENERIC_EMAIL_LABELS = GENERIC_EMAIL_DOMAINS.map(d => d.split('.')[0]);

// Safety net for records saved by older versions, which guessed links from personal email usernames
// (venky@gmail.com -> venky.in, linkedin.com/company/venky). New records are verified by the backend.
const isGuessedFromPersonalEmail = (value, email) => {
  email = primaryEmail(email);
  if (!value || !email || !email.includes('@')) return false;
  const [user, domain] = email.toLowerCase().trim().split('@');
  if (!user || !GENERIC_EMAIL_LABELS.includes((domain || '').split('.')[0])) return false;
  const v = value.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
  if (v.includes('linkedin.com/company/')) {
    const slug = v.split('/company/')[1].split('/')[0];
    return slug === user || slug === user.replace(/[^a-z0-9]/g, '-') || slug === domain.split('.')[0];
  }
  const host = v.split('/')[0];
  return GENERIC_EMAIL_LABELS.includes(host.split('.')[0]) || host.startsWith(user.split('.')[0]);
};

// A stored email/phone may hold several values: "a@x.com, b@y.com"
const splitValues = (v) => (v || '').split(',').map(x => x.trim()).filter(Boolean);
const mergeValues = (a, b) => {
  const out = [];
  [...splitValues(a), ...splitValues(b)].forEach(x => {
    if (!out.some(o => o.toLowerCase() === x.toLowerCase())) out.push(x);
  });
  return out.join(', ');
};
const primaryEmail = (email) => {
  const list = splitValues(email).filter(e => e.includes('@'));
  return list.find(e => !GENERIC_EMAIL_LABELS.includes((e.split('@')[1] || '').split('.')[0])) || list[0] || '';
};

const hostOf = (url) => url.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];

// Company website: shown only when the backend stored a verified value
const getCompanyWebsite = (companyWebsite, _rawCompanyUrl, email) => {
  if (typeof companyWebsite !== 'string' || !companyWebsite.startsWith('http')) return null;
  if (isGuessedFromPersonalEmail(companyWebsite, email)) return null;
  return { url: companyWebsite, display: hostOf(companyWebsite) };
};

// Company LinkedIn page: shown only when the backend stored a verified value
const getCompanyLinkedIn = (companyLinkedInUrl, email) => {
  if (typeof companyLinkedInUrl !== 'string' || !companyLinkedInUrl.includes('linkedin.com/company/')) return null;
  if (isGuessedFromPersonalEmail(companyLinkedInUrl, email)) return null;
  const slug = companyLinkedInUrl.split('/company/')[1].split('/')[0].split('?')[0];
  if (!slug || slug === 'unavailable') return null;
  return { url: companyLinkedInUrl, display: slug };
};





// Display-only: eases a stat from its previous value to the new one when results load
const CountUp = ({ value, duration = 700 }) => {
  const [shown, setShown] = useState(value);
  const fromRef = useRef(0);
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    const target = Number(value) || 0;
    if (reduceMotion) {
      fromRef.current = target;
      return undefined;
    }
    const from = fromRef.current;
    const start = performance.now();
    let frame;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(Math.round(from + (target - from) * eased));
      if (t < 1) frame = requestAnimationFrame(tick);
      else fromRef.current = target;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, duration, reduceMotion]);
  return reduceMotion ? value : shown;
};

export default function App() {
  const [theme, setTheme] = useState(() => {
    return localStorage.getItem('leadstream-theme') || 'light';
  });
  
  // Link Ingestion State: Single vs Multi/Batch & Uploads
  const [inputMode, setInputMode] = useState('single'); // 'single' | 'batch'
  const [postUrl, setPostUrl] = useState('');
  const [batchText, setBatchText] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [batchProgress, setBatchProgress] = useState(null); // { total, current, currentUrl, completed: [] }
  const fileInputRef = useRef(null);

  const [maxComments, setMaxComments] = useState(100); // 100 safe default to conserve Apify credits
  const scraperProvider = 'apify';
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractStep, setExtractStep] = useState('');
  
  // Active Data State
  const [currentPost, setCurrentPost] = useState(null);
  const [comments, setComments] = useState([]);
  
  // Filter States
  const [searchQuery, setSearchQuery] = useState('');
  const [deduplicateAuthors, setDeduplicateAuthors] = useState(true);
  const [excludeAuthorReplies, setExcludeAuthorReplies] = useState(false);
  const [contactOnly, setContactOnly] = useState(false);
  const [activeView, setActiveView] = useState('table'); // 'table' | 'cards'
  
  // History Drawer & Toast State
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isExportDropdownOpen, setIsExportDropdownOpen] = useState(false);
  const [historyPosts, setHistoryPosts] = useState([]);
  const [historyRuns, setHistoryRuns] = useState([]); // every fetch, including repeats of the same post
  const [toastMessage, setToastMessage] = useState(null);
  const [backendStatus, setBackendStatus] = useState('checking'); // 'healthy' | 'offline'

  // Copy helper feedback
  const [copiedId, setCopiedId] = useState(null);
  const [selectedLead, setSelectedLead] = useState(null); // Interactive Lead Detail Drawer

  const copyAllEmails = () => {
    const emails = filteredComments
      .flatMap(c => splitValues(c.email));
    const uniqueEmails = Array.from(new Set(emails));
    if (uniqueEmails.length === 0) {
      showToast('No emails found in currently filtered leads');
      return;
    }
    navigator.clipboard.writeText(uniqueEmails.join(', '));
    showToast(`Copied ${uniqueEmails.length} unique emails to clipboard!`);
    setCopiedId('bulk-emails');
    setTimeout(() => setCopiedId(null), 2500);
  };

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const copyToClipboard = (text, id) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    showToast(`Copied "${text}" to clipboard`);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const resumePollingJob = async (jobId) => {
    try {
      setIsExtracting(true);
      setExtractStep('Checking the fetch that was running...');
      const outcome = await pollJob(jobId, { onMessage: setExtractStep });
      sessionStorage.removeItem('leadstream-active-job');
      if (outcome.ok) {
        const resData = outcome.job.result || {};
        if (resData.post) await loadPostQuiet(resData.post.id);
        fetchHistory();
        showToast(`Done: ${resData.total_comments || 0} comments saved.`);
      } else {
        showToast(`Error: ${outcome.error}`);
        fetchHistory();
      }
    } catch {
      sessionStorage.removeItem('leadstream-active-job');
    } finally {
      setIsExtracting(false);
      setExtractStep('');
    }
  };

  const buildExportUrl = (postId, format = 'csv') => {
    const params = new URLSearchParams();
    params.set('format', format);
    if (deduplicateAuthors) params.set('deduplicate_authors', 'true');
    if (contactOnly) params.set('contact_only', 'true');
    if (excludeAuthorReplies) params.set('exclude_replies', 'true');
    if (searchQuery.trim()) params.set('search', searchQuery.trim());
    return `/api/export/${postId}?${params.toString()}`;
  };

  // Sync data-theme attribute on root element
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('leadstream-theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  };

  const checkHealth = async () => {
    try {
      const res = await fetch('/api/health');
      if (res.ok) {
        setBackendStatus('healthy');
      } else {
        setBackendStatus('offline');
      }
    } catch {
      setBackendStatus('offline');
    }
  };

  const fetchHistory = async () => {
    try {
      const [postsRes, runsRes] = await Promise.all([fetch('/api/posts'), fetch('/api/runs')]);
      const data = await postsRes.json();
      if (data && data.posts) {
        setHistoryPosts(data.posts);
      }
      if (runsRes.ok) {
        const runsData = await runsRes.json();
        setHistoryRuns(runsData.runs || []);
      }
    } catch (err) {
      console.error('Error fetching history:', err);
    }
  };

  // Loads a post's saved comments without a toast (used for live results while a fetch is running)
  const loadPostQuiet = async (postId) => {
    try {
      const res = await fetch(`/api/posts/${postId}`);
      if (!res.ok) return null;
      const data = await res.json();
      if (data && data.post) {
        setCurrentPost(data.post);
        setComments(data.comments || []);
      }
      return data;
    } catch {
      return null;
    }
  };

  // Polls a fetch job. While it runs, newly saved comments are shown every few seconds.
  const pollJob = async (jobId, { live = true, onMessage } = {}) => {
    let lastCollected = -1;
    let lastLoad = 0;
    for (let attempt = 0; attempt < 180; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      let job;
      try {
        const jobRes = await fetch(`/api/jobs/${jobId}`);
        if (jobRes.status === 404) return { ok: false, error: 'Fetch job not found (the server may have restarted).' };
        if (!jobRes.ok) continue;
        job = await jobRes.json();
      } catch {
        continue;
      }
      if (job.message && onMessage) onMessage(job.message);
      if (job.status === 'COMPLETED') return { ok: true, job };
      if (job.status === 'FAILED') return { ok: false, error: job.error || 'Extraction job failed', job };
      if (live && job.post_id && job.collected > 0 && job.collected !== lastCollected && Date.now() - lastLoad > 2500) {
        lastCollected = job.collected;
        lastLoad = Date.now();
        await loadPostQuiet(job.post_id);
      }
    }
    return { ok: false, error: 'Still running after 6 minutes. Open History later to see what was saved.' };
  };

  // Cost check before a fetch: never spend Apify credit on comments already saved without asking
  const confirmCost = async (url) => {
    try {
      const res = await fetch('/api/estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ post_url: url, max_comments: parseInt(maxComments, 10) })
      });
      const est = await res.json();
      if (!res.ok) {
        throw new Error(typeof est.detail === 'string' ? est.detail : 'Could not check this link');
      }
      if (!est.will_charge) {
        return { proceed: true, note: `Already saved: loading ${est.stored_comments} comments (no Apify charge)` };
      }
      if (est.stored_top_level > 0) {
        const ok = window.confirm(
          `This post already has ${est.stored_top_level} saved comments.\n\n` +
          `Fetching ${est.requested} costs about $${est.estimated_cost_usd.toFixed(2)} in Apify credit, ` +
          `and about $${est.repaid_cost_usd.toFixed(2)} of that pays again for the ${Math.min(est.stored_top_level, est.requested)} comments you already have ` +
          `(Apify cannot skip them). At most ${est.new_comments_max} new comments can be added.\n\nContinue?`
        );
        return { proceed: ok, note: ok ? `Fetching (about $${est.estimated_cost_usd.toFixed(2)} Apify)` : '' };
      }
      return { proceed: true, note: `Fetching up to ${est.requested} comments (about $${est.estimated_cost_usd.toFixed(2)} Apify)` };
    } catch (err) {
      showToast(`Error: ${err.message}`);
      return { proceed: false, note: '' };
    }
  };

  // Check backend health, fetch recent history, and resume any in-progress job on mount
  useEffect(() => {
    checkHealth();
    fetchHistory();
    const savedJobId = sessionStorage.getItem('leadstream-active-job');
    if (savedJobId) {
      resumePollingJob(savedJobId);
    }
  }, []);

  const loadCombinedView = async () => {
    try {
      const res = await fetch('/api/posts/combined');
      const data = await res.json();
      if (data && data.comments) {
        setCurrentPost({
          id: 'combined',
          title: `All Scraped Posts Combined (${data.total_posts || historyPosts.length} Posts)`,
          canonical_url: '',
          original_url: '',
          total_comments_count: data.total_comments,
          isCombined: true,
          posts: data.posts || historyPosts
        });
        setComments(data.comments || []);
        setIsHistoryOpen(false);
        showToast(`Loaded Combined View: ${data.total_comments} leads across ${data.total_posts || historyPosts.length} posts`);
      }
    } catch {
      showToast('Failed to load combined view');
    }
  };

  const loadPost = async (postId) => {
    if (postId === 'combined') {
      return loadCombinedView();
    }
    const data = await loadPostQuiet(postId);
    if (data && data.post) {
      setIsHistoryOpen(false);
      showToast(`Loaded "${data.post.title || 'Post'}" (${data.total_comments} comments)`);
    } else {
      showToast('Failed to load post data');
    }
  };

  // Detected batch URLs derived from batchText
  const detectedBatchUrls = useMemo(() => {
    return extractLinkedInUrls(batchText);
  }, [batchText]);

  // If user pastes multiple URLs into single link input, auto-switch to batch mode
  const handleSinglePaste = (e) => {
    const text = e.clipboardData.getData('text');
    const detected = extractLinkedInUrls(text);
    if (detected.length > 1) {
      e.preventDefault();
      setInputMode('batch');
      setBatchText(text);
      showToast(`Detected ${detected.length} LinkedIn links! Switched to Multi-Link mode.`);
    }
  };

  // Process uploaded document (CSV, Excel, Word, PDF, TXT)
  const processUploadedFile = async (file) => {
    const validExtensions = ['.csv', '.txt', '.pdf', '.docx', '.doc', '.xlsx', '.xlsm', '.xls'];
    const ext = '.' + file.name.split('.').pop().toLowerCase();
    if (!validExtensions.includes(ext)) {
      showToast(`Unsupported format (${ext}). Please upload CSV, Excel (.xlsx/.xls), Word (.docx), PDF, or TXT.`);
      return;
    }

    setIsUploading(true);
    showToast(`Parsing ${file.name} for LinkedIn links...`);
    const formData = new FormData();
    formData.append('file', file);

    try {
      const res = await fetch('/api/parse-links', {
        method: 'POST',
        body: formData
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || 'Failed to parse file');
      }

      if (data.urls && data.urls.length > 0) {
        setInputMode('batch');
        setUploadedFileName(data.filename);
        setBatchText(prev => {
          const existing = extractLinkedInUrls(prev);
          const combined = Array.from(new Set([...existing, ...data.urls]));
          return combined.join('\n');
        });
        showToast(`Extracted ${data.found_count} LinkedIn post links from ${data.filename}!`);
      } else {
        showToast(`No LinkedIn post URLs were found in ${data.filename}. Check that links start with linkedin.com/ or lnkd.in/`);
      }
    } catch (err) {
      showToast(`Upload error: ${err.message}`);
    } finally {
      setIsUploading(false);
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processUploadedFile(file);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  // Drag and Drop support on the hero box
  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };
  const handleDragLeave = (e) => {
    e.preventDefault();
    setIsDragging(false);
  };
  const handleDrop = async (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await processUploadedFile(e.dataTransfer.files[0]);
    }
  };

  const removeBatchUrl = (urlToRemove) => {
    const updated = detectedBatchUrls.filter(u => u !== urlToRemove);
    setBatchText(updated.join('\n'));
  };

  const handleExtract = async (e) => {
    e.preventDefault();

    if (inputMode === 'single') {
      const cleanUrl = postUrl.trim();
      const urlsInSingle = extractLinkedInUrls(cleanUrl);
      if (urlsInSingle.length > 1) {
        setInputMode('batch');
        setBatchText(cleanUrl);
        showToast(`Detected ${urlsInSingle.length} links! Switched to batch mode.`);
        return;
      }

      if (!cleanUrl) {
        showToast('Please enter a valid LinkedIn post URL');
        return;
      }

      setIsExtracting(true);
      setBatchProgress(null);
      setExtractStep('Checking saved data and cost...');

      try {
        const cost = await confirmCost(cleanUrl);
        if (!cost.proceed) {
          showToast('Fetch cancelled. No Apify credit was used.');
          return;
        }
        setExtractStep(cost.note || 'Starting the LinkedIn scraper...');

        // Background job: the scraper saves comments as they arrive and the table fills in live
        const res = await fetch('/api/extract/async', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            post_url: cleanUrl,
            max_comments: parseInt(maxComments, 10),
            provider: scraperProvider,
            force_refresh: false
          })
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(typeof data.detail === 'string' ? data.detail : 'Failed to start the fetch');
        }

        const jobId = data.job_id;
        sessionStorage.setItem('leadstream-active-job', jobId);
        const outcome = await pollJob(jobId, { onMessage: setExtractStep });
        sessionStorage.removeItem('leadstream-active-job');
        if (!outcome.ok) {
          throw new Error(outcome.error);
        }
        const resData = outcome.job.result || {};
        if (resData.post) await loadPostQuiet(resData.post.id);
        fetchHistory();
        const secs = resData.timings && resData.timings.total_ms ? ` in ${Math.round(resData.timings.total_ms / 1000)}s` : '';
        showToast(resData.reused
          ? `Loaded ${resData.total_comments} saved comments (no Apify charge).`
          : `Done: ${resData.total_comments} comments saved${secs}.`);
      } catch (err) {
        showToast(`Error: ${typeof err === 'object' && err.message ? err.message : String(err)}`);
        fetchHistory();
      } finally {
        setIsExtracting(false);
        setExtractStep('');
      }
    } else {
      // Batch mode
      const targetUrls = detectedBatchUrls;
      if (targetUrls.length === 0) {
        showToast('Please enter at least one LinkedIn post URL or upload a file');
        return;
      }

      setIsExtracting(true);
      setBatchProgress({
        total: targetUrls.length,
        current: 1,
        currentUrl: targetUrls[0],
        completed: []
      });

      const completed = [];
      let latestPostId = null;

      for (let i = 0; i < targetUrls.length; i++) {
        const url = targetUrls[i];
        setBatchProgress({
          total: targetUrls.length,
          current: i + 1,
          currentUrl: url,
          completed: [...completed]
        });
        setExtractStep(`Post ${i + 1} of ${targetUrls.length}: checking saved data and cost...`);

        try {
          const cost = await confirmCost(url);
          if (!cost.proceed) {
            completed.push({ url, success: false, error: 'Skipped (no Apify credit used)' });
            continue;
          }
          const res = await fetch('/api/extract/async', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              post_url: url,
              max_comments: parseInt(maxComments, 10),
              provider: scraperProvider
            })
          });

          const data = await res.json();
          if (!res.ok) {
            completed.push({ url, success: false, error: data.detail || 'Failed to start the fetch' });
            continue;
          }

          const outcome = await pollJob(data.job_id, {
            onMessage: (m) => setExtractStep(`Post ${i + 1} of ${targetUrls.length}: ${m}`)
          });
          if (outcome.ok) {
            const resData = outcome.job.result || {};
            completed.push({
              url,
              success: true,
              total_comments: resData.total_comments || 0,
              title: resData.post?.title || url
            });
            latestPostId = resData.post?.id || latestPostId;
          } else {
            completed.push({ url, success: false, error: outcome.error });
          }
        } catch (err) {
          completed.push({ url, success: false, error: err.message });
        }
      }

      setBatchProgress(prev => prev ? { ...prev, completed: [...completed] } : null);

      await fetchHistory();

      const successCount = completed.filter(c => c.success).length;
      if (successCount > 1) {
        await loadCombinedView();
      } else if (latestPostId) {
        await loadPostQuiet(latestPostId);
      }
      showToast(`Batch completed: ${successCount} of ${targetUrls.length} posts fetched.`);
      setIsExtracting(false);
      setExtractStep('');
    }
  };

  // Filtered leads
  const filteredComments = useMemo(() => {
    const raw = comments.filter(c => {
      // Exclude author replies if requested
      if (excludeAuthorReplies && c.depth > 0) {
        return false;
      }

      // Contact info only
      if (contactOnly && !c.email && !c.phone) {
        return false;
      }

      // Search keyword
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const nameMatch = (c.author_name || '').toLowerCase().includes(query);
        const headlineMatch = (c.author_headline || '').toLowerCase().includes(query);
        const commentMatch = (c.comment_text || '').toLowerCase().includes(query);
        const emailMatch = (c.email || '').toLowerCase().includes(query);
        const phoneMatch = (c.phone || '').toLowerCase().includes(query);
        const websiteMatch = (c.company_website || '').toLowerCase().includes(query);
        const companyMatch = (c.company_linkedin_url || '').toLowerCase().includes(query);
        return nameMatch || headlineMatch || commentMatch || emailMatch || phoneMatch || websiteMatch || companyMatch;
      }

      return true;
    });

    if (!deduplicateAuthors) {
      return raw;
    }

    const dedupMap = new Map();
    for (const item of raw) {
      const key = (item.author_profile_url || '').trim().toLowerCase() || (item.author_name || '').trim().toLowerCase();
      if (!key) {
        dedupMap.set(item.id, { ...item, commentCount: 1, allComments: [item.comment_text] });
        continue;
      }
      if (!dedupMap.has(key)) {
        dedupMap.set(key, {
          ...item,
          commentCount: 1,
          allComments: [item.comment_text]
        });
      } else {
        const existing = dedupMap.get(key);
        existing.commentCount += 1;
        if (item.comment_text && !existing.allComments.includes(item.comment_text)) {
          existing.allComments.push(item.comment_text);
        }
        existing.email = mergeValues(existing.email, item.email);
        existing.phone = mergeValues(existing.phone, item.phone);
        if (!existing.author_headline && item.author_headline) existing.author_headline = item.author_headline;
        if (!existing.company_website && item.company_website) existing.company_website = item.company_website;
        if (!existing.company_linkedin_url && item.company_linkedin_url) existing.company_linkedin_url = item.company_linkedin_url;
        if (!existing.post_title && item.post_title) existing.post_title = item.post_title;
      }
    }
    return Array.from(dedupMap.values());
  }, [comments, excludeAuthorReplies, contactOnly, searchQuery, deduplicateAuthors]);

  // KPI Metrics
  const stats = useMemo(() => {
    const total = comments.length;
    const uniqueProfiles = new Set(comments.map(c => c.author_profile_url || c.author_name)).size;
    const emailsCount = comments.filter(c => c.email && c.email.trim() !== '').length;
    const phonesCount = comments.filter(c => c.phone && c.phone.trim() !== '').length;

    return { total, uniqueProfiles, emailsCount, phonesCount };
  }, [comments]);

  const getInitials = (name) => {
    if (!name) return 'U';
    const parts = name.trim().split(' ');
    if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  return (
    <div className="app-container">
      {/* Top Application Header */}
      <header className="navbar">
        <div className="brand-wrapper">
          <div className="brand-logo" aria-label="CommentMiner logo">
            <Pickaxe size={16} color="#ffffff" strokeWidth={2.2} />
          </div>
          <div className="brand-meta">
            <span className="brand-title">CommentMiner</span>
          </div>
        </div>

        {/* Quick Post Switcher for Active / Historical Posts */}
        {historyPosts.length > 0 && (
          <div className="header-post-picker" title="Switch active dataset">
            <Layers size={13} className="picker-icon" />
            <select
              aria-label="Active Scraped Post Switcher"
              className="header-post-select"
              value={currentPost ? currentPost.id : ''}
              onChange={(e) => {
                if (e.target.value === 'combined') {
                  loadCombinedView();
                } else if (e.target.value) {
                  loadPost(e.target.value);
                }
              }}
            >
              {historyPosts.length > 1 && (
                <option value="combined">
                  ★ All Combined Posts ({historyPosts.reduce((acc, p) => acc + (p.total_comments_count || 0), 0)} leads)
                </option>
              )}
              <option value="" disabled>Individual datasets…</option>
              {historyPosts.map(p => (
                <option key={p.id} value={p.id}>
                  {p.title ? (p.title.length > 45 ? p.title.substring(0, 45) + '...' : p.title) : 'Untitled dataset'} ({p.total_comments || p.total_comments_count || 0} leads)
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="nav-badges">
          <div 
            className={`status-pill ${backendStatus === 'healthy' ? 'status-online' : 'status-offline'}`}
          >
            <span className="status-dot"></span>
            <span className="status-text">
              {backendStatus === 'healthy' ? 'Connected' : 'Offline'}
            </span>
          </div>

          <button 
            type="button" 
            className="btn-secondary nav-history-btn"
            onClick={() => setIsHistoryOpen(true)}
            aria-label="Open Saved Datasets Drawer"
          >
            <History size={13} />
            <span className="history-btn-text">History</span>
            <span className="history-count-badge">{historyRuns.length}</span>
          </button>

          <button
            type="button"
            className="btn-secondary theme-toggle-btn"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          >
            {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>
        </div>
      </header>

      {/* Primary URL Ingestion Bar & Multi-Link / Upload Section */}
      <section 
        className={`hero-box ${isDragging ? 'hero-box-dragging' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* Ingest Control Header: Mode Switcher & File Upload */}
        <div className="ingest-controls-bar">
          <div className="mode-toggle-group">
            <button
              type="button"
              className={`mode-tab-btn ${inputMode === 'single' ? 'active' : ''}`}
              onClick={() => setInputMode('single')}
              disabled={isExtracting}
            >
              <LinkIcon size={12} />
              Single link
            </button>
            <button
              type="button"
              className={`mode-tab-btn ${inputMode === 'batch' ? 'active' : ''}`}
              onClick={() => setInputMode('batch')}
              disabled={isExtracting}
            >
              <Layers size={12} />
              Multi-link / batch
              {detectedBatchUrls.length > 0 && (
                <span className="mode-badge">{detectedBatchUrls.length}</span>
              )}
            </button>
          </div>

          <div className="upload-action-group">
            {/* Scraping Limit Selector to control Apify consumption */}
            <div className="scrape-limit-selector" title="Comments limit per post">
              <span className="scrape-limit-label">Limit</span>
              <select
                aria-label="Comments limit per post"
                className="scrape-limit-select"
                value={maxComments}
                onChange={(e) => setMaxComments(Number(e.target.value))}
                disabled={isExtracting}
              >
                <option value={50}>50 comments</option>
                <option value={100}>100 comments</option>
                <option value={250}>250 comments</option>
                <option value={500}>500 comments</option>
                <option value={1000}>1,000 comments</option>
              </select>
            </div>
            <input
              type="file"
              ref={fileInputRef}
              accept=".csv,.txt,.pdf,.docx,.doc,.xlsx,.xlsm,.xls"
              onChange={handleFileUpload}
              style={{ display: 'none' }}
              disabled={isExtracting || isUploading}
            />
            <button
              type="button"
              className="btn-upload-file"
              onClick={() => fileInputRef.current?.click()}
              disabled={isExtracting || isUploading}
              title="Upload CSV, Excel (.xlsx/.xls), Word (.docx), or PDF file to extract LinkedIn links"
            >
              {isUploading ? (
                <>
                  <div className="spinner-mini"></div>
                  Parsing File...
                </>
              ) : (
                <>
                  <Upload size={12} />
                  Upload doc / CSV / Excel
                </>
              )}
            </button>
          </div>
        </div>

        {/* Ingest Form */}
        <form onSubmit={handleExtract}>
          {inputMode === 'single' ? (
            <div className="input-row mode-swap">
              <div className="url-input-wrapper">
                <input
                  type="text"
                  className="url-input"
                  placeholder="Paste single LinkedIn post URL to scrape (or paste multiple to switch to batch)..."
                  value={postUrl}
                  onChange={(e) => setPostUrl(e.target.value)}
                  onPaste={handleSinglePaste}
                  disabled={isExtracting}
                />
              </div>

              <button
                type="submit"
                className="btn-primary"
                disabled={isExtracting || !postUrl.trim()}
              >
                {isExtracting ? (
                  <>
                    <div className="spinner"></div>
                    Scraping...
                  </>
                ) : (
                  'Fetch comments'
                )}
              </button>
            </div>
          ) : (
            <div className="batch-input-container mode-swap">
              <div className="batch-textarea-wrapper">
                <textarea
                  className="batch-textarea"
                  rows={3}
                  placeholder="Paste multiple LinkedIn post URLs (one per line, comma-separated, or paste document text)..."
                  value={batchText}
                  onChange={(e) => setBatchText(e.target.value)}
                  disabled={isExtracting}
                />
              </div>

              {/* Detected links metadata bar */}
              <div className="batch-meta-row">
                <div className="batch-meta-left">
                  <span className="badge-detected-count">
                    <Sparkles size={11} />
                    {detectedBatchUrls.length} {detectedBatchUrls.length === 1 ? 'post link' : 'post links'} detected
                  </span>
                  {uploadedFileName && (
                    <span className="badge-file-attached">
                      <FileSpreadsheet size={11} />
                      {uploadedFileName}
                      <button
                        type="button"
                        className="btn-remove-file"
                        onClick={() => setUploadedFileName('')}
                        title="Clear uploaded file"
                      >
                        <X size={10} />
                      </button>
                    </span>
                  )}
                  {detectedBatchUrls.length > 0 && (
                    <button
                      type="button"
                      className="btn-text-clear"
                      onClick={() => {
                        setBatchText('');
                        setUploadedFileName('');
                      }}
                    >
                      Clear all
                    </button>
                  )}
                </div>

                <div className="batch-meta-right">
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={isExtracting || detectedBatchUrls.length === 0}
                  >
                    {isExtracting ? (
                      <>
                        <div className="spinner"></div>
                        Scraping Batch...
                      </>
                    ) : (
                      `Fetch comments (${detectedBatchUrls.length})`
                    )}
                  </button>
                </div>
              </div>

              {/* Collapsible Detected Links Tray */}
              {detectedBatchUrls.length > 0 && (
                <div className="detected-links-tray">
                  {detectedBatchUrls.map((url, idx) => (
                    <div key={idx} className="detected-link-chip" title={url}>
                      <span className="chip-index">{idx + 1}</span>
                      <span className="chip-url-text">{url}</span>
                      <button
                        type="button"
                        className="chip-remove-btn"
                        onClick={() => removeBatchUrl(url)}
                        title="Remove this URL"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </form>
      </section>

      {/* Extraction in progress animation */}
      {isExtracting && (
        <div className="extracting-banner animate-fade">
          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flex: 1, minWidth: 0 }}>
            <div className="spinner"></div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: '0.92rem', color: 'var(--accent-text)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                Extraction in Progress
                {batchProgress && (
                  <span className="progress-pill">
                    {batchProgress.current} / {batchProgress.total} Posts
                  </span>
                )}
              </div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {batchProgress ? (
                  <>Scraping: <span style={{ color: 'var(--text-primary)' }}>{batchProgress.currentUrl}</span></>
                ) : (
                  extractStep || 'Scraping comments and extracting profiles...'
                )}
              </div>
              {batchProgress && (
                <div className="progress-bar-track">
                  <div 
                    className="progress-bar-fill" 
                    style={{ width: `${Math.round(((batchProgress.current - 1) / batchProgress.total) * 100)}%` }} 
                  />
                </div>
              )}
            </div>
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', textAlign: 'right', flexShrink: 0 }}>
            {batchProgress ? `${batchProgress.completed?.length || 0} done` : 'Usually completes in 10-25 seconds'}
          </div>
        </div>
      )}

      {/* Clean Fresh Starting State when no post is actively loaded */}
      {!currentPost && !isExtracting && (
        <div className="fresh-welcome-state">
          <div className="fresh-welcome-title">Ready when you are</div>
          <div className="fresh-welcome-desc">
            Paste any LinkedIn post URL above or upload a document with links to collect and enrich commenter leads in seconds.
          </div>
          {historyPosts.length > 0 && (
            <button
              type="button"
              className="fresh-history-prompt-btn"
              onClick={() => setIsHistoryOpen(true)}
            >
              <History size={14} color="var(--accent-text)" />
              <span>Browse past posts ({historyPosts.length} saved)</span>
            </button>
          )}
        </div>
      )}

      {/* Active Post Details & Stat Cards */}
      {currentPost && (
        <section className="animate-fade">
          {/* Executive KPI Grid */}
          <div className="kpi-grid">
            <div className="kpi-card kpi-total">
              <div className="kpi-header">
                <span className="kpi-title">Total comments</span>
                <div className="kpi-icon-badge">
                  <MessageSquare size={14} />
                </div>
              </div>
              <div className="kpi-num"><CountUp value={stats.total} /></div>
              <div className="kpi-subtext">
                <span>Scraped & persisted</span>
              </div>
            </div>

            <div className="kpi-card kpi-leads">
              <div className="kpi-header">
                <span className="kpi-title">Unique leads</span>
                <div className="kpi-icon-badge">
                  <Users size={14} />
                </div>
              </div>
              <div className="kpi-num"><CountUp value={stats.uniqueProfiles} /></div>
              <div className="kpi-subtext">
                <span style={{ color: 'var(--accent-text)', fontWeight: 600 }}>
                  {stats.total > 0 ? `${Math.round((stats.uniqueProfiles / stats.total) * 100)}% unique ratio` : 'Ready to analyze'}
                </span>
              </div>
            </div>

            <div className="kpi-card kpi-emails">
              <div className="kpi-header">
                <span className="kpi-title">Emails captured</span>
                <div className="kpi-icon-badge">
                  <Mail size={14} />
                </div>
              </div>
              <div className="kpi-num"><CountUp value={stats.emailsCount} /></div>
              <div className="kpi-subtext">
                <span style={{ color: 'var(--accent-text)', fontWeight: 600 }}>
                  {stats.emailsCount > 0 ? `${stats.emailsCount} comments with an email` : 'No emails yet'}
                </span>
              </div>
            </div>

            <div className="kpi-card kpi-phones">
              <div className="kpi-header">
                <span className="kpi-title">Phone numbers</span>
                <div className="kpi-icon-badge">
                  <Phone size={14} />
                </div>
              </div>
              <div className="kpi-num"><CountUp value={stats.phonesCount} /></div>
              <div className="kpi-subtext">
                <span style={{ color: 'var(--status-amber)', fontWeight: 600 }}>
                  {stats.phonesCount > 0 ? `${stats.phonesCount} direct dials` : 'Direct contact'}
                </span>
              </div>
            </div>
          </div>

          {/* Post Header & Export Action */}
          <div className="post-action-bar">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <div className="post-title-text" title={currentPost.title || currentPost.canonical_url}>
                  {currentPost.title || 'Untitled Post'}
                </div>
                {currentPost.isCombined && (
                  <span style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem', borderRadius: '4px', background: 'var(--accent-subtle)', color: 'var(--accent-text)', fontWeight: 700, border: '1px solid var(--accent-border)' }}>
                    Combined dataset
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: '1rem', marginTop: '0.3rem', fontSize: '0.75rem', color: 'var(--text-muted)', alignItems: 'center', flexWrap: 'wrap' }}>
                {currentPost.isCombined ? (
                  <span>Aggregated across {currentPost.posts?.length || historyPosts.length} LinkedIn posts</span>
                ) : (
                  <a
                    href={currentPost.canonical_url || currentPost.original_url}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '0.25rem', textDecoration: 'none' }}
                  >
                    View on LinkedIn <ExternalLink size={11} />
                  </a>
                )}
                <span>• {filteredComments.length} {deduplicateAuthors ? 'unique leads' : 'comments'} displayed</span>
              </div>

              {/* Combined Post Quick Jump Chips */}
              {currentPost.isCombined && (currentPost.posts || historyPosts).length > 0 && (
                <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginRight: '0.2rem' }}>Filter to a single post:</span>
                  {(currentPost.posts || historyPosts).map(p => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => loadPost(p.id)}
                      style={{
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-color)',
                        color: 'var(--text-muted)',
                        fontSize: '0.72rem',
                        padding: '0.2rem 0.5rem',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                      title={`View only: ${p.title}`}
                    >
                      {p.title ? (p.title.length > 25 ? p.title.substring(0, 25) + '...' : p.title) : 'Post'} ({p.total_comments_count} leads)
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <button
                type="button"
                className={`btn-quick-action ${copiedId === 'bulk-emails' ? 'active-glow' : ''}`}
                onClick={copyAllEmails}
                title="Copy all discovered email addresses from current results"
              >
                {copiedId === 'bulk-emails' ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedId === 'bulk-emails' ? 'Emails Copied!' : 'Copy emails'}</span>
              </button>

              <div className="dropdown-container">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setIsExportDropdownOpen(prev => !prev)}
                  title="Download options: Current Post or All Data"
                >
                  <Download size={13} />
                  <span>Download</span>
                  <ChevronDown size={12} style={{ transform: isExportDropdownOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }} />
                </button>

                {isExportDropdownOpen && (
                  <div className="dropdown-menu">
                    <a
                      href={buildExportUrl(currentPost.id, 'csv')}
                      download
                      className="dropdown-item"
                      onClick={() => setIsExportDropdownOpen(false)}
                    >
                      <Download size={14} color="var(--accent-text)" />
                      <div>
                        <div>Download Current Post (CSV)</div>
                        <div className="dropdown-item-desc">
                          {currentPost.title ? (currentPost.title.length > 30 ? currentPost.title.slice(0, 30) + '...' : currentPost.title) : 'Active post'} ({filteredComments.length} leads)
                        </div>
                      </div>
                    </a>

                    <a
                      href={buildExportUrl(currentPost.id, 'xlsx')}
                      download
                      className="dropdown-item"
                      onClick={() => setIsExportDropdownOpen(false)}
                    >
                      <FileSpreadsheet size={14} color="#10b981" />
                      <div>
                        <div>Download Current Post (Excel .xlsx)</div>
                        <div className="dropdown-item-desc">
                          Formatted Excel workbook ({filteredComments.length} leads)
                        </div>
                      </div>
                    </a>

                    <div className="dropdown-divider" />

                    <a
                      href={buildExportUrl('combined', 'csv')}
                      download
                      className="dropdown-item"
                      onClick={() => setIsExportDropdownOpen(false)}
                    >
                      <FileDown size={14} color="#a855f7" />
                      <div>
                        <div>Download All Data Combined (CSV)</div>
                        <div className="dropdown-item-desc">
                          All {historyPosts.length} posts across database
                        </div>
                      </div>
                    </a>

                    <a
                      href={buildExportUrl('combined', 'xlsx')}
                      download
                      className="dropdown-item"
                      onClick={() => setIsExportDropdownOpen(false)}
                    >
                      <FileSpreadsheet size={14} color="#f59e0b" />
                      <div>
                        <div>Download All Data Combined (Excel .xlsx)</div>
                        <div className="dropdown-item-desc">
                          Complete database workbook ({historyPosts.length} posts)
                        </div>
                      </div>
                    </a>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Filtering Toolbar */}
          <div className="toolbar">
            <input
              type="text"
              className="search-input-box"
              placeholder="Filter by commenter name, headline, email, or comment keywords..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />

            <div className="toggle-group">
              <label className="custom-checkbox" style={{ color: deduplicateAuthors ? 'var(--accent-text)' : 'inherit', fontWeight: deduplicateAuthors ? 700 : 'normal' }}>
                <input
                  type="checkbox"
                  checked={deduplicateAuthors}
                  onChange={(e) => setDeduplicateAuthors(e.target.checked)}
                />
                Unique vendors only
              </label>

              <label className="custom-checkbox">
                <input
                  type="checkbox"
                  checked={excludeAuthorReplies}
                  onChange={(e) => setExcludeAuthorReplies(e.target.checked)}
                />
                Hide replies
              </label>

              <label className="custom-checkbox">
                <input
                  type="checkbox"
                  checked={contactOnly}
                  onChange={(e) => setContactOnly(e.target.checked)}
                />
                Contact info only
              </label>

              <div className="view-segment">
                <button
                  type="button"
                  className={`view-btn ${activeView === 'table' ? 'active' : ''}`}
                  onClick={() => setActiveView('table')}
                  title="Table View"
                >
                  <List size={16} />
                </button>
                <button
                  type="button"
                  className={`view-btn ${activeView === 'cards' ? 'active' : ''}`}
                  onClick={() => setActiveView('cards')}
                  title="Lead Cards View"
                >
                  <LayoutGrid size={16} />
                </button>
              </div>
            </div>
          </div>

          {/* View Container */}
          {filteredComments.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--bg-surface)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-color)' }}>
              <Users size={48} color="#475569" style={{ margin: '0 auto 1rem auto' }} />
              <h3 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '0.4rem' }}>No comments match your active filters</h3>
              <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                Try clearing the search query or unchecking "Contact info only".
              </p>
            </div>
          ) : activeView === 'table' ? (
            /* High Density Enterprise Table */
            <div className="table-container animate-fade">
              <table className="leads-table">
                <thead>
                  <tr>
                    <th>Lead name</th>
                    <th>LinkedIn profile</th>
                    {currentPost.isCombined && <th>Source post</th>}
                    <th>Headline</th>
                    <th>Email</th>
                    <th>Company website</th>
                    <th>Company LinkedIn link</th>
                    <th>Phone</th>
                    <th>Comment text</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredComments.map((comment) => (
                    <tr
                      key={comment.id}
                      onClick={() => setSelectedLead(comment)}
                      className={selectedLead && selectedLead.id === comment.id ? 'selected' : ''}
                      title="Click row to open Lead Detail Drawer"
                    >
                      <td>
                        <div className="lead-name-cell">
                          <div className="avatar-initials">
                            {getInitials(comment.author_name)}
                          </div>
                          <div>
                            <div className="lead-name-primary">
                              {comment.author_name || 'Anonymous User'}
                              {comment.depth > 0 && (
                                <span className="badge-reply">Reply</span>
                              )}
                              {deduplicateAuthors && comment.commentCount > 1 && (
                                <span style={{ marginLeft: '0.4rem', fontSize: '0.72rem', padding: '0.15rem 0.45rem', borderRadius: '4px', background: 'var(--accent-subtle)', color: 'var(--accent-text)', border: '1px solid var(--accent-border)' }}>
                                  {comment.commentCount} comments
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td>
                        {comment.author_profile_url ? (
                          <a
                            href={comment.author_profile_url}
                            target="_blank"
                            rel="noreferrer"
                            className="lead-profile-link"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span>Profile</span>
                            <ExternalLink size={12} />
                          </a>
                        ) : (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>None</span>
                        )}
                      </td>

                      {currentPost.isCombined && (
                        <td style={{ maxWidth: '160px', fontSize: '0.78rem' }}>
                          <span 
                            style={{ 
                              display: 'inline-block',
                              maxWidth: '150px',
                              overflow: 'hidden', 
                              textOverflow: 'ellipsis', 
                              whiteSpace: 'nowrap',
                              padding: '0.15rem 0.4rem', 
                              borderRadius: '4px', 
                              background: 'var(--bg-subtle)', 
                              color: 'var(--text-secondary)' 
                            }} 
                            title={comment.post_title || ''}
                          >
                            {comment.post_title ? (comment.post_title.length > 20 ? comment.post_title.substring(0, 20) + '...' : comment.post_title) : 'Post'}
                          </span>
                        </td>
                      )}

                      <td style={{ maxWidth: '190px', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                        <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={comment.author_headline || ''}>
                          {comment.author_headline || '—'}
                        </div>
                      </td>

                      <td>
                        {comment.email ? (
                          <button
                            type="button"
                            className="pill-email"
                            onClick={(e) => {
                              e.stopPropagation();
                              copyToClipboard(comment.email, `email-${comment.id}`);
                            }}
                            title="Click to copy email"
                          >
                            {copiedId === `email-${comment.id}` ? <Check size={12} /> : <Copy size={12} />}
                            <span>{comment.email}</span>
                          </button>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>—</span>
                        )}
                      </td>

                      <td>
                        {(() => {
                          const site = getCompanyWebsite(comment.company_website, comment.company_linkedin_url, comment.email, comment.comment_text);
                          if (site) {
                            return (
                              <a
                                href={site.url}
                                target="_blank"
                                rel="noreferrer"
                                className="company-badge-web"
                                onClick={(e) => e.stopPropagation()}
                                title={`Visit official website: ${site.url}`}
                              >
                                <span>{site.display}</span>
                                <ExternalLink size={11} />
                              </a>
                            );
                          }
                          return <span style={{ color: 'var(--text-muted)' }}>—</span>;
                        })()}
                      </td>

                      <td>
                        {(() => {
                          const site = getCompanyWebsite(comment.company_website, comment.company_linkedin_url, comment.email, comment.comment_text);
                          const li = getCompanyLinkedIn(comment.company_linkedin_url, comment.email, site?.url);
                          if (li) {
                            return (
                              <a
                                href={li.url}
                                target="_blank"
                                rel="noreferrer"
                                className="company-badge-li"
                                onClick={(e) => e.stopPropagation()}
                                title={`Visit official LinkedIn company page: ${li.url}`}
                              >
                                <span>{li.display}</span>
                                <ExternalLink size={11} />
                              </a>
                            );
                          }
                          return <span style={{ color: 'var(--text-muted)' }}>—</span>;
                        })()}
                      </td>

                      <td>
                        {comment.phone ? (
                          <button
                            type="button"
                            className="pill-phone"
                            onClick={(e) => {
                              e.stopPropagation();
                              copyToClipboard(comment.phone, `phone-${comment.id}`);
                            }}
                            title="Click to copy phone"
                          >
                            {copiedId === `phone-${comment.id}` ? <Check size={12} /> : <Copy size={12} />}
                            <span>{comment.phone}</span>
                          </button>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>—</span>
                        )}
                      </td>

                      <td style={{ maxWidth: '380px' }}>
                        <div
                          style={{
                            color: 'var(--text-secondary)',
                            fontSize: '0.82rem',
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden'
                          }}
                          title={deduplicateAuthors && comment.allComments ? comment.allComments.join(' | ') : comment.comment_text}
                        >
                          {deduplicateAuthors && comment.allComments ? comment.allComments.join(' | ') : comment.comment_text}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            /* Interactive Lead Cards View */
            <div className="cards-grid animate-fade">
              {filteredComments.map((comment) => (
                <div key={comment.id} className="lead-card-box">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.8rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <div className="avatar-initials" style={{ width: '42px', height: '42px', fontSize: '0.95rem' }}>
                          {getInitials(comment.author_name)}
                        </div>
                        <div>
                          <div style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--text-primary)' }}>
                            {comment.author_name || 'Anonymous User'}
                            {comment.depth > 0 && <span className="badge-reply">Reply</span>}
                          </div>
                          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                            {comment.author_headline || 'LinkedIn Member'}
                          </div>
                        </div>
                      </div>

                      {comment.author_profile_url && (
                        <a
                          href={comment.author_profile_url}
                          target="_blank"
                          rel="noreferrer"
                          className="btn-secondary"
                          style={{ padding: '0.35rem 0.6rem', fontSize: '0.75rem' }}
                        >
                          <ExternalLink size={13} />
                        </a>
                      )}
                    </div>

                    {/* Contact Pills */}
                    {(comment.email || comment.phone || comment.company_linkedin_url) && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.8rem' }}>
                        {comment.email && (
                          <button
                            type="button"
                            className="pill-email"
                            onClick={() => copyToClipboard(comment.email, `email-c-${comment.id}`)}
                          >
                            {copiedId === `email-c-${comment.id}` ? <Check size={12} /> : <Copy size={12} />}
                            {comment.email}
                          </button>
                        )}
                        {(() => {
                          const site = getCompanyWebsite(comment.company_website, comment.company_linkedin_url, comment.email, comment.comment_text);
                          if (!site) return null;
                          return (
                            <a
                              href={site.url}
                              target="_blank"
                              rel="noreferrer"
                              className="pill-email"
                              style={{ textDecoration: 'none', background: 'var(--accent-subtle)', border: '1px solid var(--accent-border)', color: 'var(--accent-text)' }}
                              title={`Visit official website: ${site.url}`}
                            >
                              <ExternalLink size={12} />
                              {site.display}
                            </a>
                          );
                        })()}
                        {(() => {
                          const site = getCompanyWebsite(comment.company_website, comment.company_linkedin_url, comment.email, comment.comment_text);
                          const li = getCompanyLinkedIn(comment.company_linkedin_url, comment.email, site?.url);
                          if (!li) return null;
                          return (
                            <a
                              href={li.url}
                              target="_blank"
                              rel="noreferrer"
                              className="pill-email"
                              style={{ textDecoration: 'none', background: 'var(--accent-subtle)', border: '1px solid var(--accent-border)', color: 'var(--accent-text)' }}
                              title={`Visit official LinkedIn company page: ${li.url}`}
                            >
                              <ExternalLink size={12} />
                              {li.display}
                            </a>
                          );
                        })()}
                        {comment.phone && (
                          <button
                            type="button"
                            className="pill-phone"
                            onClick={() => copyToClipboard(comment.phone, `phone-c-${comment.id}`)}
                          >
                            {copiedId === `phone-c-${comment.id}` ? <Check size={12} /> : <Copy size={12} />}
                            {comment.phone}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Comment text */}
                    <div className="comment-bubble">
                      "{comment.comment_text}"
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem', paddingTop: '0.8rem', borderTop: '1px solid var(--border-subtle)', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                    <span>Reactions: {comment.reaction_count || 0}</span>
                    <span>{comment.commented_at ? new Date(comment.commented_at).toLocaleDateString() : 'Recent'}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* History Drawer Modal */}
      {isHistoryOpen && (
        <div className="modal-overlay" onClick={() => setIsHistoryOpen(false)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <History size={20} color="var(--accent-text)" />
                <h2 style={{ fontSize: '1.2rem', fontWeight: 800 }}>Collection history</h2>
              </div>
              <button
                type="button"
                className="btn-secondary"
                style={{ padding: '0.35rem' }}
                onClick={() => setIsHistoryOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginBottom: '1.2rem' }}>
              Every fetch you ran, newest first, including repeats of the same post. Click one to open its saved comments (no Apify charge).
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              {historyPosts.length > 1 && (
                <div
                  onClick={() => loadCombinedView()}
                  style={{
                    background: currentPost?.id === 'combined' ? 'var(--accent-subtle)' : 'var(--bg-subtle)',
                    border: currentPost?.id === 'combined' ? '1px solid var(--accent)' : '1px solid var(--accent-border)',
                    borderRadius: 'var(--radius-md)',
                    padding: '1rem',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                    marginBottom: '0.5rem'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <Layers size={16} color="var(--accent-text)" />
                      <span style={{ fontWeight: 800, fontSize: '0.92rem', color: 'var(--text-primary)' }}>
                        All Scraped Posts Combined
                      </span>
                    </div>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, padding: '0.15rem 0.5rem', borderRadius: '4px', background: 'var(--accent-subtle)', color: 'var(--accent-text)' }}>
                      {historyPosts.reduce((acc, p) => acc + (p.total_comments_count || 0), 0)} total leads
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.5rem' }}>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      View all {historyPosts.length} posts together with unified vendor deduplication
                    </div>
                    <a
                      href={buildExportUrl('combined', 'csv')}
                      download
                      onClick={(e) => e.stopPropagation()}
                      className="history-item-download-btn"
                      title="Download complete database leads CSV"
                    >
                      <FileDown size={12} />
                      <span>Download all</span>
                    </a>
                  </div>
                </div>
              )}
              {historyRuns.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--text-muted)' }}>
                  No fetches yet.
                </div>
              ) : (
                historyRuns.map((run) => {
                  const failed = run.status === 'FAILED';
                  const running = run.status === 'IN_PROGRESS' || run.status === 'QUEUED';
                  const cost = run.from_saved_data
                    ? 'Saved data, $0'
                    : (typeof run.est_cost_usd === 'number' ? `Apify about $${run.est_cost_usd.toFixed(2)}` : 'Apify');
                  const when = run.created_at ? new Date(String(run.created_at).replace(' ', 'T') + (String(run.created_at).includes('Z') || String(run.created_at).includes('+') ? '' : 'Z')).toLocaleString() : '';
                  const isActive = currentPost && currentPost.id === run.post_id;
                  return (
                    <div
                      key={run.id}
                      onClick={() => run.post_id && run.post_total_comments > 0 && loadPost(run.post_id)}
                      style={{
                        background: isActive ? 'var(--accent-subtle)' : 'var(--bg-surface)',
                        border: isActive ? '1px solid var(--accent-border)' : '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-md)',
                        padding: '0.85rem 1rem',
                        cursor: run.post_total_comments > 0 ? 'pointer' : 'default',
                        transition: 'all 0.2s ease'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                        <div style={{ fontWeight: 700, fontSize: '0.88rem', color: 'var(--text-primary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {run.post_title || run.post_url || 'LinkedIn post'}
                        </div>
                        {run.post_id && run.post_total_comments > 0 && (
                          <a
                            href={buildExportUrl(run.post_id, 'csv')}
                            download
                            onClick={(e) => e.stopPropagation()}
                            className="history-item-download-btn"
                            title="Download this post's comments as CSV"
                          >
                            <Download size={12} />
                            <span>CSV</span>
                          </a>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.35rem 0.9rem', marginTop: '0.5rem', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                        <span style={{ color: failed ? 'var(--danger, #b42318)' : 'var(--accent-text)', fontWeight: 600 }}>
                          {failed ? 'Failed' : running ? 'Running…' : `${run.total_collected_comments || 0} comments`}
                        </span>
                        <span>Limit {run.total_expected_comments || '–'}</span>
                        <span>{cost}</span>
                        {typeof run.total_ms === 'number' && <span>{Math.max(1, Math.round(run.total_ms / 1000))}s</span>}
                        <span>{when}</span>
                      </div>
                      {failed && run.error_message && (
                        <div style={{ marginTop: '0.4rem', fontSize: '0.74rem', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={run.error_message}>
                          {run.error_message}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Interactive Lead Detail Drawer */}
      {selectedLead && (
        <div className="modal-overlay" onClick={() => setSelectedLead(null)}>
          <div className="drawer lead-drawer" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.25rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div className="avatar-initials" style={{ width: '40px', height: '40px', fontSize: '0.95rem' }}>
                  {getInitials(selectedLead.author_name)}
                </div>
                <div>
                  <h3 style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-primary)', margin: 0 }}>
                    {selectedLead.author_name || 'Anonymous User'}
                  </h3>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    {selectedLead.author_headline || 'LinkedIn Member'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="btn-secondary"
                style={{ padding: '0.35rem' }}
                onClick={() => setSelectedLead(null)}
              >
                <X size={18} />
              </button>
            </div>

            {/* Quick Actions Bar */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1.5rem', paddingBottom: '1rem', borderBottom: '1px solid var(--border-color)' }}>
              {selectedLead.author_profile_url && (
                <a
                  href={selectedLead.author_profile_url}
                  target="_blank"
                  rel="noreferrer"
                  className="lead-profile-link"
                >
                  <ExternalLink size={13} />
                  <span>View LinkedIn profile</span>
                </a>
              )}
              {selectedLead.email && (
                <button
                  type="button"
                  className="btn-quick-action"
                  onClick={() => copyToClipboard(selectedLead.email, `drawer-email`)}
                >
                  {copiedId === 'drawer-email' ? <Check size={13} /> : <Copy size={13} />}
                  <span>{selectedLead.email}</span>
                </button>
              )}
              {selectedLead.phone && (
                <button
                  type="button"
                  className="btn-quick-action"
                  onClick={() => copyToClipboard(selectedLead.phone, `drawer-phone`)}
                >
                  {copiedId === 'drawer-phone' ? <Check size={13} /> : <Copy size={13} />}
                  <span>{selectedLead.phone}</span>
                </button>
              )}
            </div>

            {/* Detailed Metadata Cards */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                  Company enrichment
                </label>
                <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.4rem', flexWrap: 'wrap' }}>
                  {(() => {
                    const site = getCompanyWebsite(selectedLead.company_website, selectedLead.company_linkedin_url, selectedLead.email, selectedLead.comment_text);
                    if (site) {
                      return (
                        <a
                          href={site.url}
                          target="_blank"
                          rel="noreferrer"
                          className="company-badge-web"
                        >
                          <ExternalLink size={12} />
                          <span>Website: {site.display}</span>
                        </a>
                      );
                    }
                    return null;
                  })()}

                  {(() => {
                    const site = getCompanyWebsite(selectedLead.company_website, selectedLead.company_linkedin_url, selectedLead.email, selectedLead.comment_text);
                    const li = getCompanyLinkedIn(selectedLead.company_linkedin_url, selectedLead.email, site?.url);
                    if (li) {
                      return (
                        <a
                          href={li.url}
                          target="_blank"
                          rel="noreferrer"
                          className="company-badge-li"
                        >
                          <ExternalLink size={12} />
                          <span>Company LinkedIn: {li.display}</span>
                        </a>
                      );
                    }
                    return null;
                  })()}

                  {!selectedLead.company_website && !selectedLead.company_linkedin_url && (
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>No domain found</span>
                  )}
                </div>
              </div>

              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                  Full comment content
                </label>
                <div style={{
                  background: 'var(--bg-primary)',
                  border: '1px solid var(--border-color)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '1rem',
                  marginTop: '0.4rem',
                  fontSize: '0.86rem',
                  color: 'var(--text-primary)',
                  lineHeight: '1.5',
                  whiteSpace: 'pre-wrap'
                }}>
                  {deduplicateAuthors && selectedLead.allComments ? selectedLead.allComments.join('\n\n---\n\n') : selectedLead.comment_text}
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.5rem', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                <span>Reactions: {selectedLead.reaction_count || 0}</span>
                <span>Commented: {selectedLead.commented_at ? new Date(selectedLead.commented_at).toLocaleString() : 'Recent'}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Toast Feedback */}
      {toastMessage && (
        <div className="toast-bar animate-fade">
          <CheckCircle2 size={18} color="#34d399" />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
