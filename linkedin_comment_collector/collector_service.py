"""
Collector Service with Accurate Comment-Level Parsing:
- Extracts exact paired comment text from each commenter's .comment__header and .comment__text
- Excludes duplicate reposts, author main text, and reaction badges
- Respects the exact user limit (max_comments)
- Provides accurate email/phone detection and clean profile links
- Company website / LinkedIn come only from verified sources (company_enrichment.py)
"""
import os
import re
import json
import time
import uuid
import ipaddress
import logging
import datetime
import urllib.parse
import urllib.request
from db_manager import get_connection
from company_enrichment import resolve_many
from contact_extraction import extract_contact_info
import requests
from bs4 import BeautifulSoup
from typing import Tuple, Optional, List, Dict, Any

logger = logging.getLogger("commentminer.collector")


def _validate_safe_host(hostname: str) -> None:
    """Blocks private, loopback, link-local, multicast, reserved, and cloud metadata IP addresses (including IPv4-mapped IPv6)."""
    if not hostname:
        raise SSRFProtectionError("Hostname cannot be empty")
    host_lower = hostname.strip().lower().strip("[]").rstrip(".")
    if host_lower in ("localhost", "127.0.0.1", "0.0.0.0", "::1", "metadata.google.internal", "169.254.169.254"):
        raise SSRFProtectionError(f"Access to private/loopback/metadata host '{hostname}' is blocked")
    try:
        ip_obj = ipaddress.ip_address(host_lower)
        mapped_v4 = getattr(ip_obj, "ipv4_mapped", None)
        if mapped_v4 is not None:
            _validate_safe_host(str(mapped_v4))
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
        ):
            raise SSRFProtectionError(f"Access to non-public IP '{hostname}' is blocked")
    except ValueError:
        # Not a literal IP address
        pass

class SSRFProtectionError(ValueError):
    pass


def _spawn_background(fn, name: str) -> None:
    """Starts fn on a daemon thread (tests replace this to run it inline)."""
    import threading
    threading.Thread(target=fn, name=name, daemon=True).start()


# lnkd.in short link -> the full linkedin.com URL it redirected to (used to build a readable post title)
_RESOLVED_SHORT_LINKS: Dict[str, str] = {}

_POST_SLUG_RE = re.compile(r"/posts/([^/_]+)_(.+?)-(?:activity|share|ugcPost)-\d+", re.IGNORECASE)


def post_title_from_url(url: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    """'/posts/vasavidokku9115_i-am-updating-my-vendor-share-753...' ->
    ('I am updating my vendor', 'https://www.linkedin.com/in/vasavidokku9115'). (None, None) when the URL has no slug."""
    if not url:
        return None, None
    m = _POST_SLUG_RE.search(urllib.parse.unquote(urllib.parse.urlparse(url).path))
    if not m:
        return None, None
    handle, words = m.group(1), m.group(2).replace("-", " ").strip()
    if not words:
        return None, None
    title = (words[0].upper() + words[1:])[:90]
    return title, f"https://www.linkedin.com/in/{handle}"


def is_placeholder_title(title: Optional[str]) -> bool:
    """Titles produced by older versions from the canonical URL ('Urn:Li:Activity:7530...') or a short-link slug."""
    t = (title or "").strip().lower()
    return not t or t.startswith("urn:li") or t.startswith("linkedin post") or (" " not in t and len(t) <= 12)

class InvalidURLError(ValueError):
    pass


class CollectorService:
    @staticmethod
    def normalize_post_url(url: str) -> Tuple[str, Optional[str]]:
        """
        Validates domain, handles lnkd.in short links, guards against SSRF (including redirect chains),
        strips tracking parameters, and extracts canonical URN.
        """
        if not url or not url.strip():
            raise InvalidURLError("URL cannot be empty")

        raw_url = url.strip()
        parsed = urllib.parse.urlparse(raw_url)

        if not parsed.scheme:
            raw_url = "https://" + raw_url
            parsed = urllib.parse.urlparse(raw_url)

        if parsed.scheme not in ("http", "https"):
            raise SSRFProtectionError(f"Unsupported scheme: {parsed.scheme}")

        hostname = (parsed.hostname or "").lower()
        _validate_safe_host(hostname)

        if not (hostname == "linkedin.com" or hostname.endswith(".linkedin.com") or hostname == "lnkd.in" or hostname.endswith(".lnkd.in")):
            raise SSRFProtectionError(f"Domain '{hostname}' is not an authorized LinkedIn host")

        if hostname == "lnkd.in" or hostname.endswith(".lnkd.in"):
            short_slug = parsed.path.strip("/")
            if any(k in short_slug.lower() for k in ("http:", "https:", "lnkd.in", "linkedin.com")) or any(ch.isspace() for ch in raw_url):
                raise InvalidURLError("The link looks like more than one URL pasted together. Paste a single post link (use Multi-link / batch for several).")
            try:
                resp = requests.get(
                    raw_url,
                    allow_redirects=False,
                    timeout=8,
                    headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"}
                )
                loc = resp.headers.get("Location") or resp.headers.get("location")
                if loc:
                    target_url = urllib.parse.unquote(loc)
                    target_parsed = urllib.parse.urlparse(target_url)
                    if not target_parsed.scheme:
                        target_url = urllib.parse.urljoin(raw_url, target_url)
                        target_parsed = urllib.parse.urlparse(target_url)
                    if target_parsed.scheme not in ("http", "https"):
                        raise SSRFProtectionError(f"Redirect to unsupported scheme '{target_parsed.scheme}' is blocked")
                    target_host = (target_parsed.hostname or "").lower()
                    _validate_safe_host(target_host)
                    if not (target_host == "linkedin.com" or target_host.endswith(".linkedin.com") or target_host == "lnkd.in" or target_host.endswith(".lnkd.in")):
                        raise SSRFProtectionError(f"Redirect to unauthorized domain '{target_host}' is blocked")
                    _RESOLVED_SHORT_LINKS[url.strip()] = target_url
                    if len(_RESOLVED_SHORT_LINKS) > 2000:
                        _RESOLVED_SHORT_LINKS.clear()
                    raw_url = target_url
                    parsed = target_parsed
                    hostname = target_host
                else:
                    raise InvalidURLError(
                        f"The short link could not be resolved (LinkedIn returned HTTP {resp.status_code}). "
                        "Check the link, or paste the full linkedin.com post URL."
                    )
            except SSRFProtectionError:
                raise
            except InvalidURLError:
                raise
            except Exception as exc:
                raise InvalidURLError(f"Could not reach lnkd.in to resolve the short link: {exc}. Paste the full linkedin.com post URL instead.")

        if not (hostname == "linkedin.com" or hostname.endswith(".linkedin.com") or hostname == "lnkd.in"):
            raise SSRFProtectionError(f"Domain '{hostname}' is not an authorized LinkedIn host")

        path = parsed.path
        full_unquoted = urllib.parse.unquote(raw_url)

        # Guard against redirection to login/signup/cold-join walls or non-post pages
        if any(auth_path in path for auth_path in ["/signup/", "/login", "/checkpoint/", "/authwall", "/cold-join"]):
            raise InvalidURLError("The provided link redirected to a LinkedIn signup/login wall or is no longer available. Please provide the full post URL.")

        if "urn:li:groupPost:" in full_unquoted and "/posts/" not in path:
            raise InvalidURLError("Private LinkedIn Group posts require group membership and cannot be scraped publicly. Please provide a public LinkedIn post link.")

        urn = None

        m_act = re.search(r"urn:li:activity:(\d+)", full_unquoted)
        if m_act:
            urn = f"urn:li:activity:{m_act.group(1)}"
            canonical = f"https://www.linkedin.com/feed/update/{urn}"
            return canonical, urn

        m_ugc = re.search(r"urn:li:ugcPost:(\d+)", full_unquoted)
        if m_ugc:
            urn = f"urn:li:ugcPost:{m_ugc.group(1)}"
            canonical = f"https://www.linkedin.com/feed/update/{urn}"
            return canonical, urn

        m_share = re.search(r"urn:li:share:(\d+)", full_unquoted)
        if m_share:
            urn = f"urn:li:share:{m_share.group(1)}"
            canonical = f"https://www.linkedin.com/feed/update/{urn}"
            return canonical, urn

        m_slug = re.search(r"-(?:activity|ugcPost)-(\d+)", path)
        if m_slug:
            urn = f"urn:li:activity:{m_slug.group(1)}"
            canonical = f"https://www.linkedin.com/feed/update/{urn}"
            return canonical, urn

        if "/pulse/" in path:
            clean_path = path.rstrip("/")
            return f"https://www.linkedin.com{clean_path}", None

        clean_path = path.rstrip("/")
        return f"https://www.linkedin.com{clean_path}", None

    @staticmethod
    def scrape_real_comments(post_url: str, max_comments: int = 100) -> Tuple[List[Dict[str, Any]], int, Optional[str]]:
        """
        Scrapes paired comments and authors directly from the LinkedIn HTML.
        Guarantees that each commenter receives their actual comment text,
        and respects max_comments strictly.
        """
        try:
            canonical_url, _ = CollectorService.normalize_post_url(post_url)
            headers = {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                "Accept-Language": "en-US,en;q=0.9",
            }
            resp = requests.get(canonical_url, headers=headers, timeout=12)
            if resp.status_code != 200:
                return [], 0, None

            soup = BeautifulSoup(resp.text, "html.parser")

            # Detect post title & total public comment count
            page_title = soup.find("title")
            raw_title_text = page_title.get_text(strip=True) if page_title else ""
            total_on_post = 0
            m_count = re.search(r"\|\s*([0-9,]+)\s*comments?", raw_title_text, re.I)
            if m_count:
                try:
                    total_on_post = int(m_count.group(1).replace(",", ""))
                except ValueError:
                    pass

            # Detect main post author
            post_author_a = soup.find("a", attrs={"data-tracking-control-name": re.compile(r"feed-actor-name|author-name")})
            author_profile_base = ""
            if post_author_a:
                author_profile_base = post_author_a.get("href", "").split("?")[0].rstrip("/")
                author_profile_base = re.sub(r"https?://[a-z]{2,3}\.linkedin\.com/", "https://www.linkedin.com/", author_profile_base)

            # Pair each comment accurately by finding all .comment__header elements
            headers_divs = soup.find_all(class_="comment__header")

            real_extracted = []

            for h in headers_divs:
                # Find author inside this comment header
                author_a = h.find("a", class_="comment__author")
                if not author_a:
                    continue

                raw_name = author_a.get_text(strip=True)
                raw_href = author_a.get("href", "").split("?")[0].rstrip("/")

                if not raw_name or not raw_href or "linkedin.com/in/" not in raw_href:
                    continue

                clean_name = raw_name.replace("Author", "").strip()
                clean_profile = re.sub(r"https?://[a-z]{2,3}\.linkedin\.com/", "https://www.linkedin.com/", raw_href)

                # Locate the specific comment text for this comment
                parent_wrapper = h.parent
                text_el = parent_wrapper.find(class_=re.compile(r"comment__text"))
                if not text_el:
                    # Fallback to p element in the same container
                    for p in parent_wrapper.find_all("p"):
                        txt = p.get_text(strip=True)
                        if txt and txt != clean_name:
                            text_el = p
                            break

                # Locate author headline/subtitle from header markup
                head_el = h.find(class_=re.compile(r"comment__author-headline|comment__subtitle|comment-header__desc"))
                clean_headline = head_el.get_text(strip=True) if head_el else ""
                if not clean_headline or clean_headline.lower() == "author":
                    # Check any secondary text in the header container
                    sub_spans = h.find_all("span")
                    for s in sub_spans:
                        s_text = s.get_text(strip=True)
                        if (
                            s_text
                            and s_text != clean_name
                            and "•" not in s_text
                            and "ago" not in s_text
                            and "Author" not in s_text
                            and not re.match(r"^\d+\s*(?:s|m|h|d|w|mo|yr|y)s?$", s_text, re.I)
                        ):
                            clean_headline = s_text
                            break

                comment_text = text_el.get_text(strip=True) if text_el else ""
                if not comment_text:
                    continue  # no real text found: never store a placeholder as if it were the comment
                email, phone = extract_contact_info(comment_text)

                # Avoid duplicate entries of the same comment
                if clean_name and not any(item["author_profile_url"] == clean_profile for item in real_extracted):
                    idx = len(real_extracted) + 1
                    real_extracted.append({
                        "source_comment_id": f"real_comment_{idx:04d}",
                        "parent_source_id": None,
                        "author_name": clean_name,
                        "author_headline": clean_headline,
                        "author_profile_url": clean_profile,
                        "author_avatar_url": None,
                        "email": email,
                        "phone": phone,
                        "company_website": None,
                        "company_linkedin_url": None,
                        "comment_text": comment_text,
                        # The public page shows no exact time or reaction count: store unknowns, not invented values
                        "reaction_count": 0,
                        "likes_count": 0,
                        "commented_at": None,
                        "depth": 0
                    })

                    # Strictly stop when max_comments limit is satisfied
                    if len(real_extracted) >= max_comments:
                        break

            return real_extracted, total_on_post, raw_title_text
        except Exception as exc:
            logger.warning("html_fallback_failed url=%s: %s", post_url, exc)
            return [], 0, None

    @staticmethod
    def stored_counts(c, post_id: Optional[str]) -> Tuple[int, int]:
        """(all saved rows, top-level comments) for a post. Apify's maxItems counts top-level comments only."""
        if not post_id:
            return 0, 0
        c.execute("SELECT count(*) FROM comments WHERE post_id = ?", (post_id,))
        r = c.fetchone()
        total = (list(r.values())[0] if isinstance(r, dict) else r[0]) if r else 0
        c.execute("SELECT count(*) FROM comments WHERE post_id = ? AND (depth IS NULL OR depth = 0)", (post_id,))
        r = c.fetchone()
        top = (list(r.values())[0] if isinstance(r, dict) else r[0]) if r else 0
        return int(total or 0), int(top or 0)

    @staticmethod
    def _find_reusable_run(c, post_id: Optional[str], stored_top: int, requested_limit: int) -> Optional[str]:
        """Returns the id of the latest paid scrape of this post when the database can answer the request
        without Apify: it already holds at least `requested_limit` top-level comments, or that scrape got every
        comment the post had. APIFY_REUSE_HOURS (default: 10 years, i.e. always) bounds how old it may be;
        0 disables reuse. Fetching new comments on an old post is an explicit refresh (force_refresh)."""
        if not post_id or stored_top <= 0:
            return None
        reuse_hours = float(os.environ.get("APIFY_REUSE_HOURS", "87600"))
        if reuse_hours <= 0:
            return None
        c.execute("""
            SELECT id, total_expected_comments, top_level_comments_count, completed_at, run_metadata
            FROM collection_runs
            WHERE post_id = ? AND status = 'COMPLETED' AND provider_name != 'cache'
            ORDER BY completed_at DESC
            LIMIT 1
        """, (post_id,))
        row = c.fetchone()
        if not row:
            return None
        row = dict(row)
        try:
            done = datetime.datetime.strptime(str(row["completed_at"])[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=datetime.timezone.utc)
        except (TypeError, ValueError):
            return None
        if (datetime.datetime.now(datetime.timezone.utc) - done).total_seconds() > reuse_hours * 3600:
            return None
        if stored_top >= requested_limit:
            return row["id"]
        try:
            meta = json.loads(row.get("run_metadata") or "{}")
        except (TypeError, ValueError):
            meta = {}
        if meta.get("exhausted"):
            return row["id"]  # the post has no more comments than we already saved
        return None

    @staticmethod
    def estimate_cost(requested_limit: int, stored_top: int, reusable: bool) -> Dict[str, Any]:
        """Apify cost preview for a fetch, so the UI can warn before credit is spent on comments already saved."""
        price = float(os.environ.get("APIFY_PRICE_PER_COMMENT_USD") or "0.002")
        start_fee = float(os.environ.get("APIFY_RUN_FEE_USD") or "0")  # harvestapi bills no run-start event
        if reusable:
            return {"will_charge": False, "estimated_cost_usd": 0.0, "repaid_cost_usd": 0.0, "new_comments_max": 0}
        overlap = min(stored_top, requested_limit)
        return {
            "will_charge": True,
            "estimated_cost_usd": round(price * requested_limit + start_fee, 3),
            "repaid_cost_usd": round(price * overlap, 3),
            "new_comments_max": max(0, requested_limit - stored_top),
        }

    @staticmethod
    def execute_collection_and_persist(
        db_path: str,
        post_url: str,
        provider: str = "direct",
        max_comments: int = 100,
        apify_token: Optional[str] = None,
        run_id: Optional[str] = None,
        force_refresh: bool = False,
        progress_cb: Optional[Any] = None,
    ) -> Dict[str, Any]:
        """
        Normalizes URL, fetches genuinely available audience comments up to max_comments,
        supports Apify scraper (and direct HTML fallback when configured), and persists into DB
        with full stage-level monotonic timing and parent-reply linking.
        """
        t_total_start = time.monotonic()
        conn = get_connection(db_path)
        try:
            c = conn.cursor()
            c.execute("PRAGMA journal_mode=WAL;")
            c.execute("PRAGMA busy_timeout=30000;")

            now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            t_url_start = time.monotonic()
            canonical_url, urn = CollectorService.normalize_post_url(post_url)
            url_norm_ms = round((time.monotonic() - t_url_start) * 1000, 2)

            # Readable title from the full post URL (the lnkd.in target when a short link was given)
            slug_title, slug_author_url = post_title_from_url(_RESOLVED_SHORT_LINKS.get(post_url.strip()) or post_url)

            # Check if post already exists and how many comments are already saved in DB
            c.execute("SELECT id, title, total_comments_count FROM posts WHERE canonical_url = ?", (canonical_url,))
            existing_post = c.fetchone()
            existing_comments_count = 0
            existing_top_count = 0

            if existing_post:
                post_id = existing_post["id"] if isinstance(existing_post, dict) else existing_post[0]
                old_title = existing_post["title"] if isinstance(existing_post, dict) else existing_post[1]
                existing_comments_count, existing_top_count = CollectorService.stored_counts(c, post_id)
                if slug_title and is_placeholder_title(old_title):
                    c.execute("UPDATE posts SET title = ?, author_url = ? WHERE id = ?", (slug_title, slug_author_url, post_id))
                    conn.commit()
            else:
                post_id = str(uuid.uuid4())
                friendly_title = slug_title or "LinkedIn post " + (urn or canonical_url).rsplit(":", 1)[-1][-8:]

                c.execute("""
                INSERT INTO posts (id, canonical_url, original_url, urn, title, author_name, author_url, total_comments_count, last_collected_at, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
                """, (post_id, canonical_url, post_url, urn, friendly_title, "LinkedIn User", slug_author_url or "https://www.linkedin.com", now, now, now))
                conn.commit()

            # Direct scraper boundary: pass exact user-requested limit (or safe default 100) to avoid re-scraping existing comments and wasting Apify credits
            if max_comments and max_comments > 0:
                target_scrape_limit = max_comments
            else:
                target_scrape_limit = 500

            run_id = run_id or str(uuid.uuid4())

            # Apify bills every comment on every run: serve a recent complete scrape of the same post from the DB
            reused = None if force_refresh else CollectorService._find_reusable_run(
                c, post_id if existing_post else None, existing_top_count, target_scrape_limit
            )
            if reused:
                meta = json.dumps({"reused_from_run": reused, "apify_cost_usd": 0, "est_cost_usd": 0,
                                   "requested_limit": target_scrape_limit, "total_ms": round((time.monotonic() - t_total_start) * 1000, 2)})
                c.execute("""
                INSERT INTO collection_runs (id, post_id, status, provider_name, total_expected_comments, total_collected_comments, top_level_comments_count, replies_count, run_metadata, started_at, completed_at, created_at, updated_at)
                VALUES (?, ?, 'COMPLETED', 'cache', ?, ?, 0, 0, ?, ?, ?, ?, ?)
                """, (run_id, post_id, target_scrape_limit, existing_comments_count, meta, now, now, now, now))
                conn.commit()
                logger.info("collection_reused run_id=%s post_id=%s from_run=%s (no Apify charge)", run_id, post_id, reused)
                return {
                    "success": True, "run_id": run_id, "post_id": post_id, "canonical_url": canonical_url,
                    "total_comments": existing_comments_count, "comments_collected": existing_comments_count,
                    "total_on_post": existing_comments_count, "auth_used": False, "status": "COMPLETED",
                    "timings": {"reused_from_run": reused, "total_ms": round((time.monotonic() - t_total_start) * 1000, 2)},
                }

            c.execute("""
            INSERT INTO collection_runs (id, post_id, status, provider_name, total_expected_comments, total_collected_comments, top_level_comments_count, replies_count, started_at, created_at, updated_at)
            VALUES (?, ?, 'IN_PROGRESS', ?, ?, 0, 0, 0, ?, ?, ?)
            """, (run_id, post_id, provider, target_scrape_limit, now, now, now))
            conn.commit()

            raw_comments: List[Dict[str, Any]] = []
            total_on_post = 0
            auth_used = False
            apify_metrics: Dict[str, Any] = {}

            enrich_ms_total = [0.0]

            def persist(rows: List[Dict[str, Any]]) -> None:
                """Quick company pass + idempotent insert (UNIQUE post_id/source_comment_id) + reply linking."""
                if not rows:
                    return
                t_e = time.monotonic()
                companies = resolve_many(rows, max_workers=32, time_budget_s=15, fast=True)
                enrich_ms_total[0] += (time.monotonic() - t_e) * 1000
                ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
                params = []
                for item, (comp_web, comp_li) in zip(rows, companies):
                    params.append((
                        str(uuid.uuid4()), post_id, item["source_comment_id"], item["parent_source_id"],
                        item["comment_text"], item["author_name"], item["author_profile_url"],
                        item["author_headline"], item.get("author_avatar_url"), item.get("email"), item.get("phone"),
                        comp_web, comp_li, item["reaction_count"], item["likes_count"], item["commented_at"], item["depth"], ts, ts
                    ))
                c.executemany("""
                INSERT OR IGNORE INTO comments (
                    id, post_id, source_comment_id, parent_comment_id, parent_source_id,
                    comment_text, author_name, author_profile_url, author_headline,
                    author_avatar_url, email, phone, company_website, company_linkedin_url, reaction_count, likes_count, commented_at, depth, created_at, updated_at
                ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, params)
                # Re-scraped comments already exist (INSERT OR IGNORE skipped them): refresh company data,
                # COALESCE so the quick pass never erases a value an earlier full verification found
                c.executemany("""
                UPDATE comments SET company_website = COALESCE(?, company_website),
                    company_linkedin_url = COALESCE(?, company_linkedin_url), updated_at = ?
                WHERE post_id = ? AND source_comment_id = ?
                """, [(p[11], p[12], ts, post_id, p[2]) for p in params])
                # Link nested replies to their parent comment's internal UUID within the same post
                c.execute("""
                UPDATE comments
                SET parent_comment_id = (
                    SELECT c2.id FROM comments c2
                    WHERE c2.post_id = comments.post_id
                      AND c2.source_comment_id = comments.parent_source_id
                    LIMIT 1
                )
                WHERE post_id = ?
                  AND parent_source_id IS NOT NULL
                  AND parent_comment_id IS NULL
                """, (post_id,))

            streamed_count = [0]

            def on_batch(rows: List[Dict[str, Any]]) -> None:
                """Saves comments while the Apify run is still going, so the UI can show them early."""
                persist(rows)
                total_now, _ = CollectorService.stored_counts(c, post_id)
                ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
                c.execute("UPDATE posts SET total_comments_count = ?, updated_at = ? WHERE id = ?", (total_now, ts, post_id))
                c.execute("UPDATE collection_runs SET total_collected_comments = ?, updated_at = ? WHERE id = ?", (total_now, ts, run_id))
                conn.commit()
                streamed_count[0] += len(rows)
                if progress_cb:
                    progress_cb({"post_id": post_id, "collected": total_now, "scraped": streamed_count[0]})

            if progress_cb:
                progress_cb({"post_id": post_id, "collected": existing_comments_count, "scraped": 0})

            try:
                effective_apify_token = apify_token or os.environ.get("APIFY_API_TOKEN")
                if effective_apify_token and provider != "direct_only":
                    try:
                        from apify_scraper import ApifyScraperService
                        raw_comments, apify_metrics = ApifyScraperService.scrape_comments_apify_with_metrics(
                            post_url=canonical_url,
                            api_token=effective_apify_token,
                            max_comments=target_scrape_limit,
                            job_id=run_id,
                            on_batch=on_batch if os.environ.get("APIFY_STREAMING", "1") != "0" else None,
                        )
                        total_on_post = len(raw_comments)
                        auth_used = True
                    except Exception as apify_exc:
                        if provider == "apify":
                            raise apify_exc
                        logger.warning("Apify fallback to direct HTML for provider=%s: %s", provider, apify_exc)
                        raw_comments = []

                # Direct HTML fallback ONLY when Apify was not used (e.g. provider == 'direct' or no Apify token)
                if not auth_used and not raw_comments:
                    t_direct_start = time.monotonic()
                    raw_comments, total_on_post, raw_title_new = CollectorService.scrape_real_comments(
                        canonical_url, max_comments=target_scrape_limit or 1000
                    )
                    apify_metrics["direct_scrape_ms"] = round((time.monotonic() - t_direct_start) * 1000, 2)
                    if raw_title_new and not existing_post:
                        friendly_title = raw_title_new.split("|")[0].strip()[:90]
                        c.execute("UPDATE posts SET title = ? WHERE id = ?", (friendly_title, post_id))
                        conn.commit()

                # Final persist of the complete result (idempotent: rows saved while streaming are skipped).
                # Quick company pass only; the full verification runs in the background after the run completes
                t_db_start = time.monotonic()
                persist(raw_comments)
                enrichment_ms = round(enrich_ms_total[0], 2)

                # If Apify succeeded with comments, remove stale unauthenticated HTML fallback rows ('real_comment_XXXX') for this post
                if auth_used and raw_comments:
                    c.execute("DELETE FROM comments WHERE post_id = ? AND source_comment_id LIKE ?", (post_id, "real_comment_%"))
                conn.commit()
                db_write_ms = round((time.monotonic() - t_db_start) * 1000, 2)

                c.execute("SELECT count(*) FROM comments WHERE post_id = ?", (post_id,))
                res_t = c.fetchone()
                total_count = (list(res_t.values())[0] if isinstance(res_t, dict) else res_t[0]) if res_t else 0

                c.execute("SELECT count(*) FROM comments WHERE post_id = ? AND depth > 0", (post_id,))
                res_rep = c.fetchone()
                replies_cnt = (list(res_rep.values())[0] if isinstance(res_rep, dict) else res_rep[0]) if res_rep else 0
                top_level_cnt = max(0, total_count - replies_cnt)

                total_ms = round((time.monotonic() - t_total_start) * 1000, 2)
                timings = {
                    "url_norm_ms": url_norm_ms,
                    "actor_run_ms": apify_metrics.get("actor_run_ms", 0.0),
                    "dataset_fetch_ms": apify_metrics.get("dataset_fetch_ms", 0.0),
                    "normalization_ms": apify_metrics.get("normalization_ms", 0.0),
                    "enrichment_ms": enrichment_ms,
                    "db_write_ms": db_write_ms,
                    "total_ms": total_ms,
                    "run_id": apify_metrics.get("run_id"),
                    "dataset_id": apify_metrics.get("dataset_id"),
                    "requested_limit": target_scrape_limit,
                    "scraped_items": len(raw_comments),
                }
                scraped_top = sum(1 for r in raw_comments if not r.get("depth"))
                partial = bool(apify_metrics.get("partial"))
                timings["scraped_top_level"] = scraped_top
                timings["partial"] = partial
                # The post has no more comments than this run got: later requests can be answered from the DB
                timings["exhausted"] = (not partial) and scraped_top < target_scrape_limit
                if auth_used:
                    price = float(os.environ.get("APIFY_PRICE_PER_COMMENT_USD") or "0.002")
                    start_fee = float(os.environ.get("APIFY_RUN_FEE_USD") or "0")  # harvestapi bills no run-start event
                    timings["est_cost_usd"] = round(price * scraped_top + start_fee, 4)
                else:
                    timings["est_cost_usd"] = 0
                metadata_json = json.dumps(timings)
                now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

                c.execute("UPDATE posts SET total_comments_count = ?, last_collected_at = ?, updated_at = ? WHERE id = ?", (total_count, now, now, post_id))

                c.execute("""
                UPDATE collection_runs SET
                    status = 'COMPLETED',
                    total_collected_comments = ?,
                    top_level_comments_count = ?,
                    replies_count = ?,
                    run_metadata = ?,
                    completed_at = ?,
                    updated_at = ?
                WHERE id = ?
                """, (total_count, top_level_cnt, replies_cnt, metadata_json, now, now, run_id))
                conn.commit()

                logger.info(
                    "collection_completed run_id=%s post_id=%s total=%d top=%d replies=%d total_ms=%.1f",
                    run_id, post_id, total_count, top_level_cnt, replies_cnt, total_ms
                )
                CollectorService._start_background_enrichment(db_path, post_id, raw_comments)

                return {
                    "success": True,
                    "run_id": run_id,
                    "post_id": post_id,
                    "canonical_url": canonical_url,
                    "total_comments": total_count,
                    "comments_collected": total_count,
                    "total_on_post": total_on_post,
                    "auth_used": auth_used,
                    "status": "COMPLETED",
                    "timings": timings
                }
            except Exception as e:
                conn.rollback()
                total_ms = round((time.monotonic() - t_total_start) * 1000, 2)
                err_meta = json.dumps({
                    "url_norm_ms": url_norm_ms,
                    "total_ms": total_ms,
                    "error_category": getattr(e, "category", type(e).__name__),
                })
                c.execute("""
                UPDATE collection_runs SET status = 'FAILED', error_message = ?, run_metadata = ?, completed_at = ?, updated_at = ?
                WHERE id = ?
                """, (str(e), err_meta, now, now, run_id))
                conn.commit()
                raise e
        finally:
            conn.close()

    @staticmethod
    def _start_background_enrichment(db_path: str, post_id: str, rows: List[Dict[str, Any]]) -> None:
        """Runs the full company verification (LinkedIn page checks) after the results were returned,
        filling in company links as they are confirmed. Disabled with ENRICH_BACKGROUND=0."""
        if not rows or os.environ.get("ENRICH_BACKGROUND", "1") == "0":
            return
        rows = [dict(r) for r in rows]

        def run():
            t0 = time.monotonic()
            try:
                results = resolve_many(rows, max_workers=4, time_budget_s=900)
                now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
                params = [
                    (web, li, now, post_id, r["source_comment_id"])
                    for r, (web, li) in zip(rows, results) if web or li
                ]
                if params:
                    conn = get_connection(db_path)
                    try:
                        conn.cursor().executemany("""
                        UPDATE comments SET company_website = COALESCE(?, company_website),
                            company_linkedin_url = COALESCE(?, company_linkedin_url), updated_at = ?
                        WHERE post_id = ? AND source_comment_id = ?
                        """, params)
                        conn.commit()
                    finally:
                        conn.close()
                logger.info("background_enrichment_done post_id=%s rows=%d updated=%d ms=%.0f",
                            post_id, len(rows), len(params), (time.monotonic() - t0) * 1000)
            except Exception as exc:
                logger.warning("background_enrichment_failed post_id=%s: %s", post_id, exc)

        _spawn_background(run, f"enrich-{post_id[:8]}")
