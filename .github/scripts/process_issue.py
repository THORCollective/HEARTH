import os
import re
import time

import requests
from bs4 import BeautifulSoup
import pypdf
import docx
import io
from pathlib import Path
import random
import sys
from urllib.parse import urlparse

_REPO_ROOT = str(Path(__file__).resolve().parent.parent.parent)
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

from scripts.cti_extract import extract_readable_text
from scripts.public_transport import PublicProxy, PublicSession
from scripts.url_safety import UnsafeURLError, check_public_url

MAX_REDIRECTS = 5
MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024  # after decompression
MAX_DOWNLOAD_SECONDS = 60  # for one link, redirects included
MAX_BROWSER_SECONDS = 300  # for all attempts at one link
MAX_BROWSER_BYTES = 100 * 1024 * 1024


def _read_limited(response):
    """Load a streamed response's body, giving up if it is too big."""
    body = bytearray()
    with response:
        for chunk in response.iter_content(64 * 1024):
            body += chunk
            if len(body) > MAX_DOWNLOAD_BYTES:
                raise requests.exceptions.RequestException(
                    f"the page is larger than {MAX_DOWNLOAD_BYTES // 1024 // 1024} MB"
                )
    response._content = bytes(body)  # what .content and .text read from
    return response


def _follow(session, url, **kwargs):
    for _ in range(MAX_REDIRECTS + 1):
        check_public_url(url)
        response = session.get(url, allow_redirects=False, stream=True, **kwargs)
        location = response.headers.get('location')
        if not (response.is_redirect and location):
            return _read_limited(response)
        response.close()
        # Use a new connection for the next hop: the server may be closing this one.
        session.get_adapter(url).close()
        url = requests.compat.urljoin(response.url, location)
    raise requests.exceptions.TooManyRedirects(f"Exceeded {MAX_REDIRECTS} redirects")


def safe_get(url, **kwargs):
    """requests.get that refuses non-public hosts, on the first hop and every redirect.

    Submitted links come from untrusted issues and the response is echoed back
    to the public issue, so a redirect to an internal address must not be
    followed blindly. See scripts/url_safety.py. Size and total time are capped
    too.
    """
    with PublicSession(MAX_DOWNLOAD_SECONDS) as session:
        try:
            response = _follow(session, url, **kwargs)
        except requests.exceptions.RequestException:
            if not session.expired:
                raise
        if session.expired:
            raise requests.exceptions.Timeout("the download took too long")
        return response


def get_user_agent():
    """
    Returns a random user agent string to simulate normal browser traffic.
    """
    user_agents = [
        # Chrome on Windows
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
        # Chrome on Mac
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        # Firefox on Windows
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:123.0) Gecko/20100101 Firefox/123.0',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:122.0) Gecko/20100101 Firefox/122.0',
        # Firefox on Mac
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:123.0) Gecko/20100101 Firefox/123.0',
        # Safari on Mac
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2.1 Safari/605.1.15',
        # Edge on Windows
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 Edg/122.0.0.0',
    ]
    return random.choice(user_agents)

# Scheme is OPTIONAL on purpose. Submitters routinely paste a bare
# "example.com/post" — browsers and curl both accept it, so it does not look
# wrong. Requiring "https?://" made process_issue return before issuing a single
# HTTP request, and the downstream workflow then told the submitter "the website
# is blocking automated access" — sending them off to hand-copy an article that
# was in fact perfectly reachable (issue #395, ox.security, HTTP 200).
# The optional <...> wrapper covers markdown autolinking.
SOURCE_URL_RE = re.compile(
    r'### Link to Original Source\s*\n\s*'
    r'<?((?:https?://)?[^\s<>]+\.[a-zA-Z]{2,}(?:/[^\s<>]*)?)>?'
)


def parse_source_url(issue_body):
    """Extract the submitted source URL, normalised to an absolute https URL.

    Returns None when no URL can be parsed — a PARSE failure, which is a
    different thing from a fetch failure and must not be reported as one.
    """
    m = SOURCE_URL_RE.search(issue_body or "")
    if not m:
        return None
    url = m.group(1).strip()
    if not url.lower().startswith(("http://", "https://")):
        url = "https://" + url
    return url


def is_medium_url(url):
    """True only for medium.com and its subdomains, not URLs that merely contain the text."""
    host = (urlparse(url).hostname or "").lower()
    return host == "medium.com" or host.endswith(".medium.com")


def get_medium_content(url):
    """
    Special handling for Medium articles which often block scrapers.
    Tries multiple approaches to get the content.
    """
    # Try the ?format=json endpoint that Medium provides
    if is_medium_url(url):
        try:
            json_url = url.split('?')[0] + '?format=json'
            headers = {
                'User-Agent': get_user_agent(),
                'Accept': 'application/json',
            }
            response = safe_get(json_url, timeout=15, headers=headers)
            response.raise_for_status()

            # Medium prefixes JSON with ])}while(1);</x>
            json_text = response.text.replace('])}while(1);</x>', '', 1)
            import json
            data = json.loads(json_text)

            # Extract the article content from the JSON
            payload = data.get('payload', {})
            value = payload.get('value', {})

            # Get title
            title = value.get('title', '')

            # Get paragraphs from content
            content = value.get('content', {})
            body_model = content.get('bodyModel', {})
            paragraphs_data = body_model.get('paragraphs', [])

            paragraphs = []
            if title:
                paragraphs.append(f"# {title}\n")

            for para in paragraphs_data:
                para_text = para.get('text', '').strip()
                para_type = para.get('type', '')

                # Skip empty paragraphs
                if not para_text:
                    continue

                # Format based on paragraph type
                if para_type == 'H3':
                    paragraphs.append(f"### {para_text}")
                elif para_type == 'H4':
                    paragraphs.append(f"#### {para_text}")
                elif para_type in ['P', 'BLOCKQUOTE', 'PRE']:
                    paragraphs.append(para_text)
                elif para_type == 'OLI' or para_type == 'ULI':
                    paragraphs.append(f"- {para_text}")
                else:
                    paragraphs.append(para_text)

            if paragraphs:
                print(f"✅ Successfully extracted content from Medium JSON API ({len(paragraphs)} paragraphs)")
                return '\n\n'.join(paragraphs)
        except Exception as e:
            print(f"⚠️  Medium JSON API attempt failed: {e}, trying standard scraping...")

    return None

def get_cti_content(url):
    """
    Downloads and extracts text content from a given URL.
    Supports HTML (with JS rendering fallback), PDF, and DOCX formats.
    Handles Brotli (br) and Zstandard (zstd) compression.
    """
    # Try Medium-specific approach first
    if is_medium_url(url):
        medium_content = get_medium_content(url)
        if medium_content:
            return medium_content

    try:
        headers = {
            'User-Agent': get_user_agent(),
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            'Accept-Encoding': 'gzip, deflate, br, zstd',
            'DNT': '1',
            'Connection': 'keep-alive',
            'Upgrade-Insecure-Requests': '1',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'Cache-Control': 'max-age=0',
        }
        # Explicitly allow automatic decompression
        # Note: requires 'brotli' and 'zstandard' packages for br/zstd compression
        response = safe_get(url, timeout=15, headers=headers)
        response.raise_for_status()

        # Debug: Check if content is compressed/binary
        content_type = response.headers.get('content-type', '').lower()
        content_encoding = response.headers.get('content-encoding', '').lower()

        print(f"Content-Type: {content_type}")
        print(f"Content-Encoding: {content_encoding}")
        print(f"Response length: {len(response.content)} bytes")

        # Ensure proper text encoding
        if 'charset' not in content_type:
            response.encoding = response.apparent_encoding or 'utf-8'

        # Check if response is actually HTML text
        is_binary = response.content[:100].count(b'\x00') > 5  # Null bytes indicate binary
        if is_binary:
            print("⚠️  Content appears to be binary/compressed, attempting text decoding...")
            # Try to decode as text
            try:
                text_content = response.content.decode('utf-8', errors='ignore')
                if len(text_content.strip()) < 100:
                    return f"Error: Content appears to be binary or compressed and could not be decoded"
            except:
                return f"Error: Unable to decode binary content"

        if 'pdf' in content_type:
            with io.BytesIO(response.content) as f:
                reader = pypdf.PdfReader(f)
                text = "".join(page.extract_text() for page in reader.pages)
            return text
        elif 'vnd.openxmlformats-officedocument.wordprocessingml.document' in content_type:
            with io.BytesIO(response.content) as f:
                doc = docx.Document(f)
                text = "\n".join([para.text for para in doc.paragraphs])
            return text
        else:
            # Use response.text which respects the encoding we set
            soup = BeautifulSoup(response.text, 'html.parser')

            # Remove unwanted tags
            for script_or_style in soup(["script", "style", "meta", "noscript"]):
                script_or_style.decompose()

            # Try to find main content areas (common article/content containers)
            content_selectors = [
                'article',
                '.entry-content',
                '.post-content',
                '.article-content',
                'main',
                '[role="main"]'
            ]

            content_area = None
            for selector in content_selectors:
                content_area = soup.select_one(selector)
                if content_area:
                    break

            # Use content area if found, otherwise full body
            target = content_area if content_area else soup

            # Extract text, preserving paragraphs
            paragraphs = []
            for element in target.find_all(['p', 'h1', 'h2', 'h3', 'h4', 'li']):
                text = element.get_text(strip=True)
                if text and len(text) > 20:  # Filter out very short snippets
                    paragraphs.append(text)

            # Join paragraphs with double newlines
            text = '\n\n'.join(paragraphs)

            # Basic cleanup - only remove truly problematic characters
            # Keep most unicode, just remove control characters except newlines/tabs
            import re
            text = re.sub(r'[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]', '', text)

            final_text = text if text.strip() else " ".join(soup.stripped_strings)

            # Check if content seems valid (has enough words and reasonable length)
            word_count = len(final_text.split())
            if word_count < 100:
                # Content is suspiciously short - might be JS-rendered
                print(f"⚠️  Content seems too short ({word_count} words), trying JS rendering...")
                js_content = try_js_rendering(url)
                if js_content and len(js_content.split()) > word_count:
                    print(f"✅ JS rendering succeeded ({len(js_content.split())} words)")
                    return js_content

                # Heaviest fallback: a real headless browser, which can solve
                # JS bot-challenges (e.g. AWS WAF) the paths above cannot.
                browser_content = fetch_with_browser(url)
                if browser_content and len(browser_content.split()) > word_count:
                    print(f"✅ Browser rendering succeeded ({len(browser_content.split())} words)")
                    return browser_content

            return final_text

    except UnsafeURLError as e:
        return f"Error: This link can't be fetched automatically. {e}"
    except requests.exceptions.HTTPError as e:
        if e.response.status_code == 404:
            return f"Error: URL not found (404). Please verify the URL is correct and try again. URL attempted: {url}"
        else:
            return f"Error fetching URL (HTTP {e.response.status_code}): {e}"
    except requests.exceptions.RequestException as e:
        return f"Error fetching URL: {e}"
    except Exception as e:
        return f"Error processing content: {e}"

def try_js_rendering(url):
    """
    Re-fetch with a plain browser user agent and extract with readability.
    This is a lightweight approach that works in GitHub Actions.
    """
    try:
        response = safe_get(url, timeout=20, headers={'User-Agent': get_user_agent()})
        return extract_readable_text(response.content)

    except ImportError:
        print("⚠️  readability-lxml not available, skipping JS rendering")
        return None
    except Exception as e:
        print(f"⚠️  JS rendering failed: {e}")
        return None

def fetch_with_browser(url, attempts=3, min_words=120):
    """
    Render the page in a headless Chromium browser to defeat JavaScript bot
    challenges (e.g. AWS WAF, Cloudflare) that serve no extractable content to
    a plain HTTP client. Returns extracted article text, or None on failure.

    The challenge solves in variable time and occasionally fails outright, so
    each attempt waits for the network to settle and then polls for real
    content (reloading if still stuck), and the whole launch is retried. This
    is the heaviest fallback and only runs after the lightweight paths return
    too little content, so the common case never pays the browser cost.
    """
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("⚠️  playwright not available, skipping browser fallback")
        return None

    deadline = time.monotonic() + MAX_BROWSER_SECONDS

    def ms(limit):
        """``limit``, or the time left if that is shorter. Playwright reads 0 as no limit."""
        return max(1, min(limit, (deadline - time.monotonic()) * 1000))

    with PublicProxy(deadline, MAX_BROWSER_BYTES) as proxy:
        for attempt in range(1, attempts + 1):
            if time.monotonic() >= deadline:
                print("⚠️  Browser fallback ran out of time")
                break
            text = ''
            try:
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(
                        headless=True,
                        timeout=ms(30000),
                        # The proxy decides what the browser can reach, so
                        # nothing may go around it: not loopback, which
                        # Chromium exempts by default, and not WebRTC over UDP.
                        proxy={'server': proxy.url, 'bypass': '<-loopback>'},
                        args=['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
                    )
                    try:
                        page = browser.new_page(user_agent=get_user_agent())
                        page.goto(url, wait_until='domcontentloaded', timeout=ms(45000))
                        # Let the challenge script run and reload the page.
                        try:
                            page.wait_for_load_state('networkidle', timeout=ms(15000))
                        except Exception:
                            pass
                        # Poll until real content appears; nudge with a reload if stuck.
                        for i in range(15):
                            page.wait_for_timeout(ms(2000))
                            # Not page.content(): it has no timeout, so a page
                            # stuck in a script would hold the job.
                            html = page.locator('html').inner_html(timeout=ms(15000))
                            text = extract_readable_text(html)
                            if len(text.split()) >= min_words or time.monotonic() >= deadline:
                                break
                            if i in (5, 10):
                                try:
                                    page.reload(wait_until='domcontentloaded', timeout=ms(45000))
                                except Exception:
                                    pass
                    finally:
                        browser.close()
            except Exception as e:
                print(f"⚠️  Browser attempt {attempt}/{attempts} failed: {e}")
                continue
            if len(text.split()) >= min_words:
                return text
            print(f"⚠️  Browser attempt {attempt}/{attempts}: insufficient content ({len(text.split())} words)")

    return None

def save_cti_content_to_file(content, issue_number):
    """
    Saves the CTI content to a file in the .hearth/intel-drops directory.
    """
    try:
        # Create the directory if it doesn't exist
        intel_drops_dir = Path(".hearth/intel-drops")
        intel_drops_dir.mkdir(parents=True, exist_ok=True)
        
        # Save the content to a file
        filename = f"issue-{issue_number}-cti.txt"
        file_path = intel_drops_dir / filename
        
        with open(file_path, 'w', encoding='utf-8') as f:
            f.write(content)
        
        print(f"✅ Successfully saved CTI content to {file_path}")
        return str(file_path)
    except Exception as e:
        print(f"❌ Error saving CTI content to file: {e}")
        return None

def update_github_issue(issue_number, new_body):
    """
    Updates the body of a GitHub issue.
    """
    token = os.getenv('GITHUB_TOKEN')
    repo = os.getenv('GITHUB_REPOSITORY')
    if not (token and repo):
        print("Missing GITHUB_TOKEN or GITHUB_REPOSITORY env variables.")
        return

    url = f"https://api.github.com/repos/{repo}/issues/{issue_number}"
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github.v3+json"
    }
    data = {"body": new_body}
    response = requests.patch(url, json=data, headers=headers)
    
    if response.status_code == 200:
        print(f"Successfully updated issue #{issue_number}.")
    else:
        print(f"Failed to update issue #{issue_number}. Status: {response.status_code}, Response: {response.text}")

def main():
    issue_body = os.getenv('ISSUE_BODY')
    issue_number = os.getenv('ISSUE_NUMBER')
    
    if not issue_body or not issue_number:
        print("Missing ISSUE_BODY or ISSUE_NUMBER env variables.")
        return

    # Find the URL in the issue body
    cti_url = parse_source_url(issue_body)
    if not cti_url:
        print(
            "No CTI link found in the issue body — could not parse a URL from "
            "the '### Link to Original Source' section. This is a PARSE failure, "
            "not a fetch failure: no request was attempted."
        )
        return

    print(f"Processing CTI link: {cti_url}")

    # Check if the content has already been processed
    if "*(This will be processed automatically by our system. Please leave this section as is.)*" not in issue_body:
        print("Content already processed. Checking if file exists...")
        
        # For regeneration cases, check if the file exists
        expected_file = Path(f".hearth/intel-drops/issue-{issue_number}-cti.txt")
        if expected_file.exists():
            print(f"CTI file already exists: {expected_file}")
            return
        else:
            print(f"CTI file not found: {expected_file}. Re-downloading content...")
            # Continue with download even though it was "processed" before

    # Download the full content
    print("Downloading CTI content from URL...")
    content = get_cti_content(cti_url)

    # An empty / near-empty result is a failure, not a 0-char "success": a JS
    # bot-challenge (e.g. AWS WAF) can return no extractable text without raising
    # an HTTP error. Route it to the failure path so the submitter is asked to
    # paste the content instead of seeing a misleading download confirmation.
    if content and not content.startswith("Error") and len(content.strip()) < 50:
        content = (
            "Error: The page returned no extractable text. This usually means the "
            "site is behind a JavaScript bot-challenge (e.g. AWS WAF or Cloudflare) "
            "that automated fetching could not pass."
        )

    # Check if content starts with "Error:" (our error messages, not content containing the word "error")
    if content.startswith("Error"):
        # Provide specific guidance based on the error type
        guidance = ""
        if "403" in content or "Forbidden" in content:
            guidance = "\n\n**This appears to be a Medium article or site that blocks automated access.**\n\n**How to proceed:**\n1. **Manually copy the article content** and paste it in this section (replacing this message)\n2. Or **export the article as PDF** and attach it to this issue\n3. Or try accessing the article from a different URL (some Medium articles have multiple URLs)\n\n**Tips for copying Medium content:**\n- Open the article in your browser\n- Select all text (Ctrl+A or Cmd+A)\n- Copy and paste the full article text below, replacing this entire section"
        elif "404" in content:
            guidance = "\n\n**The URL appears to be incorrect or the article has been removed.**\n\nPlease verify the URL and update this issue with the correct link."
        else:
            guidance = "\n\n*Please check the URL and try again, or paste the content manually.*"

        final_content = f"### CTI Content\n\n❌ **Failed to retrieve or process content from the URL.**\n\n**Details:**\n```\n{content}\n```{guidance}"
    else:
        # Save the full content to a file
        file_path = save_cti_content_to_file(content, issue_number)
        
        if file_path:
            # Update the issue body to indicate successful download
            content_preview = content[:500] + "..." if len(content) > 500 else content
            final_content = f"### CTI Content\n\n✅ **Content successfully downloaded and saved to file.**\n\n**Content Preview:**\n```\n{content_preview}\n```\n\n**Full content length:** {len(content):,} characters\n**Saved to:** `{file_path}`\n\n*The full content has been downloaded and will be processed automatically.*"
        else:
            final_content = f"### CTI Content\n\n❌ **Failed to save content to file.**\n\n**Content Preview:**\n```\n{content[:1000]}...\n```\n\n*Please try again or contact an administrator.*"
    
    # Replace the placeholder text with the status update
    # Use re.escape to prevent special characters in final_content from being interpreted as regex
    new_issue_body = re.sub(
        r'### CTI Content\s*\n\s*\*\(This will be processed automatically by our system\. Please leave this section as is\.\)\*',
        lambda m: final_content,
        issue_body
    )

    if new_issue_body != issue_body:
        update_github_issue(issue_number, new_issue_body)

if __name__ == "__main__":
    main() 