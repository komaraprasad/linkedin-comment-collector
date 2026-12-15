"""Credit protection, streamed (early) results, run history, cost preview, titles and contact parsing."""
import os
import unittest
from unittest.mock import MagicMock, patch

import api_server
from collector_service import CollectorService, post_title_from_url, is_placeholder_title
from contact_extraction import extract_contact_info
from db_manager import init_db

TEST_DB = os.path.join(os.path.dirname(__file__), "test_credit_speed.db")
URL = "https://www.linkedin.com/feed/update/urn:li:activity:7222333444555666777"


def make_comments(n, start=0):
    return [{
        "source_comment_id": f"c{i}", "parent_source_id": None, "comment_text": f"Interested {i}",
        "author_name": f"A{i}", "author_profile_url": f"https://www.linkedin.com/in/a{i}", "author_headline": "Dev",
        "author_avatar_url": "", "email": None, "phone": None, "company_website": None,
        "company_linkedin_url": None, "reaction_count": 0, "likes_count": 0,
        "commented_at": "2026-10-28 12:00:00", "depth": 0,
    } for i in range(start, start + n)]


class _DbCase(unittest.TestCase):
    def setUp(self):
        self._clean()
        init_db(TEST_DB)

    def tearDown(self):
        self._clean()

    @staticmethod
    def _clean():
        for ext in ("", "-wal", "-shm"):
            if os.path.exists(TEST_DB + ext):
                os.remove(TEST_DB + ext)

    def run_fetch(self, limit, **kw):
        return CollectorService.execute_collection_and_persist(
            db_path=TEST_DB, post_url=URL, provider="apify", apify_token="t", max_comments=limit, **kw
        )


class TestCreditProtection(_DbCase):
    def test_same_or_smaller_limit_never_charges_again_even_days_later(self):
        with patch("apify_scraper.ApifyScraperService.scrape_comments_apify_with_metrics",
                   return_value=(make_comments(50), {"run_status": "SUCCEEDED"})) as apify:
            self.run_fetch(50)
            self.run_fetch(50)
            self.run_fetch(20)
            self.assertEqual(apify.call_count, 1)

    def test_bigger_limit_on_post_that_had_no_more_comments_is_free(self):
        # Asked for 50, the post only had 30: asking for 100 later cannot find more, so no new charge
        with patch("apify_scraper.ApifyScraperService.scrape_comments_apify_with_metrics",
                   return_value=(make_comments(30), {"run_status": "SUCCEEDED"})) as apify:
            self.run_fetch(50)
            res = self.run_fetch(100)
            self.assertEqual(apify.call_count, 1)
            self.assertEqual(res["total_comments"], 30)

    def test_bigger_limit_charges_and_adds_only_new_comments(self):
        with patch("apify_scraper.ApifyScraperService.scrape_comments_apify_with_metrics",
                   side_effect=[(make_comments(50), {}), (make_comments(100), {})]) as apify:
            self.run_fetch(50)
            res = self.run_fetch(100)
            self.assertEqual(apify.call_count, 2)
            self.assertEqual(res["total_comments"], 100)

    def test_partial_cost_cap_run_is_not_treated_as_complete(self):
        with patch("apify_scraper.ApifyScraperService.scrape_comments_apify_with_metrics",
                   side_effect=[(make_comments(20), {"partial": True}), (make_comments(50), {})]) as apify:
            self.run_fetch(50)
            self.run_fetch(50)
            self.assertEqual(apify.call_count, 2)

    def test_estimate_reports_repaid_cost(self):
        with patch.object(api_server, "DB_FILE", TEST_DB), \
             patch("apify_scraper.ApifyScraperService.scrape_comments_apify_with_metrics",
                   return_value=(make_comments(50), {})):
            self.run_fetch(50)
            same = api_server.estimate_fetch(api_server.EstimateRequest(post_url=URL, max_comments=50))
            self.assertFalse(same["will_charge"])
            self.assertEqual(same["estimated_cost_usd"], 0)
            bigger = api_server.estimate_fetch(api_server.EstimateRequest(post_url=URL, max_comments=100))
            self.assertTrue(bigger["will_charge"])
            self.assertAlmostEqual(bigger["repaid_cost_usd"], 0.1)
            self.assertEqual(bigger["new_comments_max"], 50)
            new_post = api_server.estimate_fetch(api_server.EstimateRequest(
                post_url="https://www.linkedin.com/feed/update/urn:li:activity:7999", max_comments=100))
            self.assertTrue(new_post["will_charge"])
            self.assertEqual(new_post["repaid_cost_usd"], 0)


class TestHistoryAndTitles(_DbCase):
    def test_every_fetch_is_listed_in_history(self):
        with patch.object(api_server, "DB_FILE", TEST_DB), \
             patch("apify_scraper.ApifyScraperService.scrape_comments_apify_with_metrics",
                   side_effect=[(make_comments(50), {}), (make_comments(100), {})]):
            self.run_fetch(50)
            self.run_fetch(50)   # served from saved data
            self.run_fetch(100)  # paid again
            runs = api_server.list_runs(limit=50)["runs"]
            self.assertEqual(len(runs), 3)
            self.assertEqual(sum(1 for r in runs if r["from_saved_data"]), 1)
            self.assertEqual([r for r in runs if r["from_saved_data"]][0]["est_cost_usd"], 0)

    def test_title_from_post_url(self):
        title, author = post_title_from_url(
            "https://www.linkedin.com/posts/vasavidokku9115_i-am-updating-my-vendor-distribution-list-share-7530648824554426370-DSkX/?utm_source=share")
        self.assertEqual(title, "I am updating my vendor distribution list")
        self.assertEqual(author, "https://www.linkedin.com/in/vasavidokku9115")
        self.assertTrue(is_placeholder_title("Urn:Li:Activity:7530648825317998592"))
        self.assertFalse(is_placeholder_title("I am updating my vendor distribution list"))

    def test_placeholder_title_is_replaced_on_next_fetch(self):
        slug_url = "https://www.linkedin.com/posts/jane_hiring-react-developers-activity-7222333444555666777-abcd"
        with patch("apify_scraper.ApifyScraperService.scrape_comments_apify_with_metrics",
                   return_value=(make_comments(5), {})):
            res = CollectorService.execute_collection_and_persist(
                db_path=TEST_DB, post_url=URL, provider="apify", apify_token="t", max_comments=5)
            CollectorService.execute_collection_and_persist(
                db_path=TEST_DB, post_url=slug_url, provider="apify", apify_token="t", max_comments=5)
        with patch.object(api_server, "DB_FILE", TEST_DB):
            self.assertEqual(api_server._load_post_row(res["post_id"])["title"], "Hiring react developers")


class TestStreaming(_DbCase):
    def test_comments_are_saved_while_the_actor_is_running(self):
        """Batches handed to on_batch are in the database before the Apify run finishes."""
        page1 = [{"id": f"s{i}", "commentary": f"Comment {i}"} for i in range(10)]
        page2 = [{"id": f"s{i}", "commentary": f"Comment {i}"} for i in range(10, 25)]
        seen_progress = []

        client = MagicMock()
        client.actor.return_value.start.return_value = {"id": "run1", "status": "RUNNING", "defaultDatasetId": "ds1"}
        statuses = iter([{"id": "run1", "status": "RUNNING", "defaultDatasetId": "ds1"},
                         {"id": "run1", "status": "SUCCEEDED", "defaultDatasetId": "ds1"}])
        client.run.return_value.get.side_effect = lambda: next(statuses)
        pages = {0: page1, 10: page2, 25: []}
        client.dataset.return_value.list_items.side_effect = (
            lambda offset=0, limit=1000: MagicMock(items=[x for k, v in pages.items() if k >= offset for x in v][:limit] if offset in pages else [])
        )

        def progress(p):
            seen_progress.append(p["collected"])

        with patch("apify_scraper.ApifyClient", return_value=client), \
             patch.dict(os.environ, {"APIFY_POLL_SECONDS": "0"}):
            res = self.run_fetch(25, progress_cb=progress)
        self.assertEqual(res["total_comments"], 25)
        self.assertTrue(any(0 < c < 25 for c in seen_progress) or seen_progress[-1] == 25)
        self.assertGreaterEqual(len(seen_progress), 2, "progress must be reported before the run completes")
        client.actor.return_value.start.assert_called_once()
        client.actor.return_value.call.assert_not_called()


class TestContactExtraction(unittest.TestCase):
    def test_no_false_positives(self):
        for text in ("She is great at sales. Thanks for sharing", "Order 20241105 1234 shipped",
                     "ref 1234567890", "Posted 2024-11-05 at 10:30"):
            self.assertEqual(extract_contact_info(text), (None, None), text)

    def test_real_contacts(self):
        self.assertEqual(extract_contact_info("reach john at acme.com")[0], "john@acme.com")
        self.assertEqual(extract_contact_info("john[at]gmail.com")[0], "john@gmail.com")
        self.assertEqual(extract_contact_info("mail ravi@isite.com.")[0], "ravi@isite.com")
        self.assertEqual(extract_contact_info("call 9876543210")[1], "9876543210")
        self.assertEqual(extract_contact_info("+91 98765 43210")[1], "+91 98765 43210")
        self.assertEqual(extract_contact_info("(415) 555-1234")[1], "(415) 555-1234")

    def test_all_emails_and_phones_in_one_comment(self):
        email, phone = extract_contact_info(
            "Mail ravi@abc.com or ravi.k@xyz.com (also RAVI@abc.com), or john [at] acme [dot] io. "
            "Call 9876543210 / +91 91234 56789")
        self.assertEqual(email, "ravi@abc.com, ravi.k@xyz.com, john@acme.io")
        self.assertEqual(phone, "9876543210, +91 91234 56789")

    def test_merge_and_primary_email(self):
        from contact_extraction import merge_values
        from company_enrichment import primary_email
        self.assertEqual(merge_values("a@x.com, b@y.com", "b@y.com", None, "c@z.com"), "a@x.com, b@y.com, c@z.com")
        self.assertIsNone(merge_values(None, ""))
        self.assertEqual(primary_email("me@gmail.com, me@acme.com"), "me@acme.com")
        self.assertEqual(primary_email("me@gmail.com"), "me@gmail.com")


if __name__ == "__main__":
    unittest.main()
