from __future__ import annotations

import contextlib
import gzip
import io
import json
import math
import sys
import unittest
import urllib.request
from pathlib import Path
from unittest.mock import MagicMock, patch

# Ensure python/ is on sys.path so tests run seamlessly from repo root or anywhere
_tests_dir = Path(__file__).resolve().parent
_python_dir = _tests_dir.parent
if str(_python_dir) not in sys.path:
    sys.path.insert(0, str(_python_dir))

from shadojus_world_cams.client import (
    ALLOWED_CAM_HOSTS,
    EARTH_RADIUS_KM,
    VALID_CATEGORIES,
    VALID_MEDIA_TYPES,
    WorldCams,
    _ApprovedRedirects,
    _clean_text,
    cone_geometry,
    destination_point,
    haversine_km,
    is_approved_media_url,
    validate_cam,
)
from shadojus_world_cams.cli import main


SAMPLE_CAM_FIXTURE = {
    "id": "fi-tie-c01501",
    "sourceId": "digitraffic-fi",
    "name": "Vt 1 Lohja, Muijala",
    "category": "TRAFFIC",
    "country": "FI",
    "lat": 60.2862,
    "lon": 24.1235,
    "azimuthDeg": 0,
    "fovDeg": 60,
    "mediaType": "snapshot-jpg",
    "imageUrl": "https://weathercam.digitraffic.fi/C0150101.jpg",
    "pageUrl": "https://tie.digitraffic.fi/api/weathercam/v1/stations/C01501",
    "operator": "Fintraffic Tie Oy (Finland)",
    "license": "CC BY 4.0",
    "attribution": "Traffic Management Finland / Fintraffic Digitraffic (CC BY 4.0)",
    "refreshSeconds": 600,
}

SAMPLE_VOLCANO_CAM = {
    "id": "us-usgs-kilauea-kp1",
    "sourceId": "usgs-volcanoes",
    "name": "Kilauea Caldera from HVO",
    "category": "VOLCANO",
    "country": "US",
    "lat": 19.421,
    "lon": -155.287,
    "azimuthDeg": 135,
    "fovDeg": 60,
    "mediaType": "official-page",
    "imageUrl": None,
    "pageUrl": "https://volcanoes.usgs.gov/volcanoes/kilauea/kilauea_sub_page_10.html",
    "operator": "U.S. Geological Survey (USGS)",
    "license": "US Public Domain (17 U.S.C. 105)",
    "attribution": "U.S. Geological Survey (USGS) Volcano Hazards Program",
    "refreshSeconds": 900,
}

SAMPLE_ALLSKY_CAM = {
    "id": "cl-eso-paranal-allsky",
    "sourceId": "eso-allsky",
    "name": "Paranal Observatory All-Sky Camera",
    "category": "OBSERVATORY",
    "country": "CL",
    "lat": -24.627,
    "lon": -70.404,
    "azimuthDeg": None,
    "fovDeg": 360,
    "mediaType": "official-page",
    "imageUrl": None,
    "pageUrl": "https://www.eso.org/public/outreach/webcams/",
    "operator": "European Southern Observatory (ESO)",
    "license": "CC BY 4.0",
    "attribution": "ESO (European Southern Observatory) - CC BY 4.0",
    "refreshSeconds": 300,
}


class TestHostPolicy(unittest.TestCase):
    """Test URL security and host policy validation."""

    def test_allowed_hosts_constant_type_and_non_empty(self):
        self.assertIsInstance(ALLOWED_CAM_HOSTS, frozenset)
        self.assertGreater(len(ALLOWED_CAM_HOSTS), 10)
        self.assertIn("tie.digitraffic.fi", ALLOWED_CAM_HOSTS)
        self.assertIn("cwwp2.dot.ca.gov", ALLOWED_CAM_HOSTS)
        self.assertIn("volcanoes.usgs.gov", ALLOWED_CAM_HOSTS)

    def test_allowed_hosts_match_sources_json_if_present(self):
        repo_sources = _python_dir.parent / "data" / "SOURCES.json"
        if not repo_sources.exists():
            self.skipTest("data/SOURCES.json not found in repository root")
        with open(repo_sources, "r", encoding="utf-8") as f:
            data = json.load(f)
        extracted_hosts = set()
        for src in data.get("sources", []):
            for h in src.get("allowedHosts", []):
                extracted_hosts.add(h)
        self.assertEqual(ALLOWED_CAM_HOSTS, frozenset(extracted_hosts))

    def test_accept_valid_https_url(self):
        self.assertTrue(is_approved_media_url("https://tie.digitraffic.fi/api/weathercam/v1/stations/C01501"))
        self.assertTrue(is_approved_media_url("https://weathercam.digitraffic.fi/C0150101.jpg"))
        self.assertTrue(is_approved_media_url("https://volcanoes.usgs.gov/image.jpg"))

    def test_accept_standard_port_443(self):
        self.assertTrue(is_approved_media_url("https://tie.digitraffic.fi:443/api/weathercam/v1/stations/C01501"))

    def test_accept_uppercase_host(self):
        self.assertTrue(is_approved_media_url("https://TIE.DIGITRAFFIC.FI/api/weathercam"))
        self.assertTrue(is_approved_media_url("https://WeatherCam.Digitraffic.Fi/cam.jpg"))

    def test_reject_http_scheme(self):
        self.assertFalse(is_approved_media_url("http://tie.digitraffic.fi/api/weathercam"))

    def test_reject_rtsp_scheme(self):
        self.assertFalse(is_approved_media_url("rtsp://tie.digitraffic.fi/live.sdp"))

    def test_reject_file_and_javascript_and_data_schemes(self):
        self.assertFalse(is_approved_media_url("file:///etc/passwd"))
        self.assertFalse(is_approved_media_url("javascript:alert(1)"))
        self.assertFalse(is_approved_media_url("data:image/jpeg;base64,..."))

    def test_reject_ipv4_literal(self):
        self.assertFalse(is_approved_media_url("https://192.168.1.1/cam.jpg"))
        self.assertFalse(is_approved_media_url("https://127.0.0.1:443/test"))
        self.assertFalse(is_approved_media_url("https://8.8.8.8/image.jpg"))

    def test_reject_ipv6_literal(self):
        self.assertFalse(is_approved_media_url("https://[2001:db8::1]/stream"))
        self.assertFalse(is_approved_media_url("https://[::1]/cam.jpg"))

    def test_reject_embedded_credentials(self):
        self.assertFalse(is_approved_media_url("https://admin:password@tie.digitraffic.fi/feed"))
        self.assertFalse(is_approved_media_url("https://user@weathercam.digitraffic.fi/cam.jpg"))

    def test_reject_non_standard_port_8443(self):
        self.assertFalse(is_approved_media_url("https://tie.digitraffic.fi:8443/api"))
        self.assertFalse(is_approved_media_url("https://cwwp2.dot.ca.gov:8080/data"))

    def test_reject_subdomain_spoof(self):
        self.assertFalse(is_approved_media_url("https://tie.digitraffic.fi.evil.com/cam.jpg"))
        self.assertFalse(is_approved_media_url("https://evil-weathercam.digitraffic.fi/test"))
        self.assertFalse(is_approved_media_url("https://attacker.com/?redirect=https://tie.digitraffic.fi"))

    def test_reject_wildcard_prefix_subdomain(self):
        self.assertFalse(is_approved_media_url("https://sub.tie.digitraffic.fi/cam.jpg"))

    def test_reject_non_string_and_empty(self):
        self.assertFalse(is_approved_media_url(None))
        self.assertFalse(is_approved_media_url(12345))
        self.assertFalse(is_approved_media_url(""))
        self.assertFalse(is_approved_media_url("   "))
        self.assertFalse(is_approved_media_url(["https://tie.digitraffic.fi"]))


class TestCamValidation(unittest.TestCase):
    """Test validate_cam function against schema rules."""

    def test_valid_camera_passes(self):
        errors = validate_cam(SAMPLE_CAM_FIXTURE)
        self.assertEqual(errors, [])

    def test_valid_camera_with_none_image_and_azimuth(self):
        errors = validate_cam(SAMPLE_ALLSKY_CAM)
        self.assertEqual(errors, [])

    def test_reject_non_dict(self):
        self.assertEqual(validate_cam("not a dict"), ["cam must be a dictionary"])

    def test_reject_missing_required_fields(self):
        cam = {
            "category": "TRAFFIC",
            "lat": 60.0,
            "lon": 24.0,
            "pageUrl": "https://tie.digitraffic.fi/cam",
        }
        errors = validate_cam(cam)
        error_text = " ".join(errors)
        self.assertIn("id is required", error_text)
        self.assertIn("name is required", error_text)
        self.assertIn("operator is required", error_text)
        self.assertIn("license is required", error_text)
        self.assertIn("attribution is required", error_text)

    def test_reject_invalid_category(self):
        cam = dict(SAMPLE_CAM_FIXTURE)
        cam["category"] = "INVALID_CAT"
        errors = validate_cam(cam)
        self.assertTrue(any("category must be one of" in e for e in errors))

        cam["category"] = "traffic"  # Must be UPPERCASE
        errors = validate_cam(cam)
        self.assertTrue(any("category must be one of" in e for e in errors))

    def test_reject_out_of_range_coordinates(self):
        cam = dict(SAMPLE_CAM_FIXTURE)
        cam["lat"] = 91.5
        errors = validate_cam(cam)
        self.assertTrue(any("lat must be a number between -90 and 90" in e for e in errors))

        cam["lat"] = 60.0
        cam["lon"] = 185.0
        errors = validate_cam(cam)
        self.assertTrue(any("lon must be a number between -180 and 180" in e for e in errors))

    def test_reject_invalid_azimuth(self):
        cam = dict(SAMPLE_CAM_FIXTURE)
        cam["azimuthDeg"] = 360  # Must be 0 <= x < 360
        errors = validate_cam(cam)
        self.assertTrue(any("azimuthDeg" in e for e in errors))

        cam["azimuthDeg"] = -5
        errors = validate_cam(cam)
        self.assertTrue(any("azimuthDeg" in e for e in errors))

    def test_reject_unapproved_urls(self):
        cam = dict(SAMPLE_CAM_FIXTURE)
        cam["pageUrl"] = "http://tie.digitraffic.fi/cam"  # HTTP rejected
        errors = validate_cam(cam)
        self.assertTrue(any("pageUrl" in e for e in errors))

        cam["pageUrl"] = "https://tie.digitraffic.fi/cam"
        cam["imageUrl"] = "https://evil.com/cam.jpg"  # Unapproved host
        errors = validate_cam(cam)
        self.assertTrue(any("imageUrl" in e for e in errors))


class TestHaversine(unittest.TestCase):
    """Test haversine great-circle distance calculation."""

    def test_helsinki_to_tallinn_approx_80km(self):
        # Helsinki: 60.1699 N, 24.9384 E; Tallinn: 59.4370 N, 24.7535 E
        dist = haversine_km(60.1699, 24.9384, 59.4370, 24.7535)
        # Expected distance ~82 km (≈ 80 km)
        self.assertGreater(dist, 75.0)
        self.assertLess(dist, 90.0)
        self.assertAlmostEqual(dist, 82.0, delta=3.0)

    def test_zero_distance_for_same_point(self):
        dist = haversine_km(45.0, 10.0, 45.0, 10.0)
        self.assertEqual(dist, 0.0)

    def test_symmetry(self):
        d1 = haversine_km(60.0, 25.0, 19.0, -155.0)
        d2 = haversine_km(19.0, -155.0, 60.0, 25.0)
        self.assertAlmostEqual(d1, d2, places=6)


class TestConeGeometry(unittest.TestCase):
    """Test viewing cone and full circle GeoJSON polygon generation."""

    def test_directional_cone_closed_ring_and_point_count(self):
        # steps = 16 -> ring = [apex] + 17 arc points + [apex] = 19 points
        steps = 16
        feature = cone_geometry(SAMPLE_CAM_FIXTURE, range_km=1.0, steps=steps)
        self.assertEqual(feature["type"], "Feature")
        self.assertEqual(feature["geometry"]["type"], "Polygon")

        ring = feature["geometry"]["coordinates"][0]
        self.assertEqual(len(ring), steps + 3)
        # Verify ring is closed: first == last
        self.assertEqual(ring[0], ring[-1])

    def test_directional_cone_apex_matching(self):
        feature = cone_geometry(SAMPLE_CAM_FIXTURE, range_km=2.5)
        ring = feature["geometry"]["coordinates"][0]
        apex = [round(SAMPLE_CAM_FIXTURE["lon"], 6), round(SAMPLE_CAM_FIXTURE["lat"], 6)]
        self.assertEqual(ring[0], apex)
        self.assertEqual(ring[-1], apex)

    def test_north_facing_cone_arc_points_have_lat_greater_than_apex(self):
        # Azimuth 0 is due North: all arc points should have lat > apex lat
        cam = dict(SAMPLE_CAM_FIXTURE)
        cam["azimuthDeg"] = 0
        cam["fovDeg"] = 60
        feature = cone_geometry(cam, range_km=2.0, steps=16)
        ring = feature["geometry"]["coordinates"][0]
        apex = ring[0]
        apex_lat = apex[1]

        # Arc points are from index 1 to len(ring)-2
        arc_points = ring[1:-1]
        for pt in arc_points:
            pt_lat = pt[1]
            self.assertGreater(
                pt_lat,
                apex_lat,
                f"North-facing cone point latitude {pt_lat} must be greater than apex latitude {apex_lat}",
            )

    def test_omnidirectional_cam_generates_full_circle(self):
        # When azimuthDeg is None: 72 segments (73 points)
        feature = cone_geometry(SAMPLE_ALLSKY_CAM, range_km=5.0)
        ring = feature["geometry"]["coordinates"][0]
        self.assertEqual(len(ring), 73)
        self.assertEqual(ring[0], ring[-1])
        self.assertIsNone(feature["properties"]["azimuthDeg"])
        self.assertEqual(feature["properties"]["rangeKm"], 5.0)

    def test_properties_payload(self):
        feature = cone_geometry(SAMPLE_VOLCANO_CAM, range_km=3.0)
        props = feature["properties"]
        self.assertEqual(props["id"], SAMPLE_VOLCANO_CAM["id"])
        self.assertEqual(props["azimuthDeg"], 135)
        self.assertEqual(props["fovDeg"], 60)
        self.assertEqual(props["rangeKm"], 3.0)


class TestWorldCams(unittest.TestCase):
    """Test WorldCams directory search, filtering, and methods."""

    def setUp(self):
        self.wc = WorldCams()
        # Ensure our test fixtures are present for query tests
        self.wc.cams = [
            dict(SAMPLE_CAM_FIXTURE),
            dict(SAMPLE_VOLCANO_CAM),
            dict(SAMPLE_ALLSKY_CAM),
        ]

    def test_get_by_id(self):
        cam = self.wc.get("fi-tie-c01501")
        self.assertIsNotNone(cam)
        self.assertEqual(cam["name"], "Vt 1 Lohja, Muijala")

        missing = self.wc.get("non-existent-cam")
        self.assertIsNone(missing)

    def test_near_ordering_and_distance(self):
        # Query near Helsinki: (60.17, 24.94)
        # Muijala is ~50 km away; Hawaii and Chile are thousands of km away
        results = self.wc.near(60.17, 24.94, radius_km=100.0)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["id"], "fi-tie-c01501")
        self.assertIn("distanceKm", results[0])
        self.assertGreater(results[0]["distanceKm"], 40.0)
        self.assertLess(results[0]["distanceKm"], 60.0)

    def test_near_category_filter(self):
        # Should return nothing if category is VOLCANO within 100km of Helsinki
        results = self.wc.near(60.17, 24.94, radius_km=100.0, category="VOLCANO")
        self.assertEqual(len(results), 0)

    def test_search_substring(self):
        res1 = self.wc.search("Lohja")
        self.assertEqual(len(res1), 1)
        self.assertEqual(res1[0]["id"], "fi-tie-c01501")

        res2 = self.wc.search("caldera")
        self.assertEqual(len(res2), 1)
        self.assertEqual(res2[0]["id"], "us-usgs-kilauea-kp1")

        res3 = self.wc.search("USGS")
        self.assertEqual(len(res3), 1)
        self.assertEqual(res3[0]["operator"], "U.S. Geological Survey (USGS)")

        res4 = self.wc.search("volcano", category="VOLCANO")
        self.assertEqual(len(res4), 1)
        self.assertEqual(res4[0]["id"], "us-usgs-kilauea-kp1")

        res5 = self.wc.search("eso-allsky")
        self.assertEqual(len(res5), 1)
        self.assertEqual(res5[0]["id"], "cl-eso-paranal-allsky")

    def test_categories_aggregation(self):
        counts = self.wc.categories()
        self.assertEqual(counts.get("TRAFFIC"), 1)
        self.assertEqual(counts.get("VOLCANO"), 1)
        self.assertEqual(counts.get("OBSERVATORY"), 1)

    def test_geojson_export(self):
        fc = self.wc.geojson()
        self.assertEqual(fc["type"], "FeatureCollection")
        self.assertEqual(len(fc["features"]), 3)
        feat0 = fc["features"][0]
        self.assertEqual(feat0["geometry"]["type"], "Point")
        self.assertEqual(feat0["geometry"]["coordinates"], [24.1235, 60.2862])

    def test_sources_reader(self):
        sources = self.wc.sources()
        self.assertIsInstance(sources, list)

    def test_live_digitraffic_regex_validation(self):
        with self.assertRaises(ValueError):
            WorldCams.live_digitraffic("invalid-id")

        with self.assertRaises(ValueError):
            WorldCams.live_digitraffic("12345")

        with self.assertRaises(ValueError):
            WorldCams.live_digitraffic("C123")  # Must have 5 digits

    @patch("shadojus_world_cams.client._opener.open")
    def test_live_digitraffic_mocked_fetch_gzip(self, mock_urlopen):
        payload = json.dumps({
            "id": "C01501",
            "properties": {"names": {"fi": "Muijala"}},
        }).encode("utf-8")
        mock_response = MagicMock()
        mock_response.read.return_value = gzip.compress(payload)
        mock_response.headers = {"Content-Encoding": "gzip"}
        mock_response.__enter__.return_value = mock_response
        mock_urlopen.return_value = mock_response

        data = WorldCams.live_digitraffic("C01501")
        self.assertEqual(data["id"], "C01501")
        self.assertEqual(data["properties"]["names"]["fi"], "Muijala")

        # Verify request parameters
        call_args, call_kwargs = mock_urlopen.call_args
        req = call_args[0]
        self.assertEqual(req.full_url, "https://tie.digitraffic.fi/api/weathercam/v1/stations/C01501")
        self.assertEqual(req.headers.get("Digitraffic-user"), "open-world-cams")
        self.assertEqual(req.headers.get("Accept-encoding"), "gzip")

    @patch("shadojus_world_cams.client._opener.open")
    def test_live_digitraffic_all_stations(self, mock_urlopen):
        payload = json.dumps({
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [24.94, 60.17, 0]},
                "properties": {"id": "C99999", "name": "TestStation", "presets": [{"id": "C9999901", "inCollection": True}]},
            }],
        }).encode("utf-8")
        mock_response = MagicMock()
        mock_response.read.return_value = gzip.compress(payload)
        mock_response.headers = {"content-encoding": "GZIP"}
        mock_response.__enter__.return_value = mock_response
        mock_urlopen.return_value = mock_response

        WorldCams._live_cache_cams = None
        WorldCams._live_cache_ts = 0.0
        cams = WorldCams.live_digitraffic_cams()
        self.assertEqual(len(cams), 1)
        self.assertEqual(cams[0]["id"], "fi-C9999901")
        req = mock_urlopen.call_args[0][0]
        self.assertEqual(req.full_url, "https://tie.digitraffic.fi/api/weathercam/v1/stations")
        WorldCams._live_cache_cams = None
        WorldCams._live_cache_ts = 0.0

    @patch("shadojus_world_cams.client._opener.open")
    def test_live_digitraffic_rejects_oversized_responses(self, mock_open):
        for body in (gzip.compress(b"0" * 5000), b"0" * 5000):
            mock_response = MagicMock()
            mock_response.read.side_effect = lambda n, b=body: b[:n]
            mock_response.headers = {"Content-Encoding": "gzip"} if body[:2] == b"\x1f\x8b" else {}
            mock_response.__enter__.return_value = mock_response
            mock_open.return_value = mock_response
            with patch("shadojus_world_cams.client.MAX_JSON_BYTES", 1000):
                with self.assertRaisesRegex(ValueError, "too large"):
                    WorldCams.live_digitraffic("C01501")

    def test_redirects_stay_on_the_allow_list(self):
        handler = _ApprovedRedirects()
        req = urllib.request.Request("https://tie.digitraffic.fi/a")
        for bad in ("http://tie.digitraffic.fi/b", "https://127.0.0.1/", "https://evil.example/"):
            with self.assertRaisesRegex(ValueError, "not approved"):
                handler.redirect_request(req, None, 302, "Found", {}, bad)
        self.assertIsNotNone(handler.redirect_request(req, None, 302, "Found", {}, "https://tie.digitraffic.fi/b"))

    def test_untrusted_text_and_ids(self):
        self.assertEqual(_clean_text("A\x1b[31mB\u202eC\n"), "A [31mB C")
        with self.assertRaises(ValueError):
            WorldCams.live_digitraffic("C01501\n")
        self.assertFalse(is_approved_media_url("https://tie.digitraffic.fi/a\nb"))
        self.assertFalse(is_approved_media_url("https://tie.digitraffic.fi\\@evil.example/"))


class TestCLI(unittest.TestCase):
    """Test CLI commands via main() capturing stdout."""

    @classmethod
    def setUpClass(cls):
        cls.wc = WorldCams()
        if not cls.wc.cams:
            cls.wc.cams = [SAMPLE_CAM_FIXTURE]
        cls.first_cam = cls.wc.cams[0]

    def test_cli_near_command(self):
        lat = str(self.first_cam["lat"])
        lon = str(self.first_cam["lon"])
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ret = main(["near", lat, lon, "--radius", "50.0"])
        self.assertEqual(ret, 0)
        out = buf.getvalue()
        self.assertIn("camera", out.lower())

    def test_cli_near_json_and_comma_and_flag_positions(self):
        lat = str(self.first_cam["lat"])
        lon = str(self.first_cam["lon"])
        for argv in [
            ["near", lat, lon, "--radius", "50.0", "--json"],
            ["--json", "near", f"{lat},{lon}", "--radius", "50.0"],
            ["near", "--json", f"{lat},{lon}", "--radius", "50.0"],
        ]:
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                ret = main(argv)
            self.assertEqual(ret, 0)
            data = json.loads(buf.getvalue())
            self.assertIsInstance(data, list)
            self.assertGreater(len(data), 0)

    @patch.object(WorldCams, "live_digitraffic_cams", return_value=[SAMPLE_CAM_FIXTURE])
    def test_cli_live_flag(self, mock_live):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ret = main(["--live", "--json", "search", "fi-tie-c01501"])
        self.assertEqual(ret, 0)
        data = json.loads(buf.getvalue())
        self.assertTrue(any(c["id"] == "fi-tie-c01501" for c in data))
        mock_live.assert_called_once()

    def test_cli_search_command(self):
        query = self.first_cam["name"].split()[0]
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ret = main(["search", query])
        self.assertEqual(ret, 0)
        out = buf.getvalue()
        self.assertIn(self.first_cam["id"], out)

    def test_cli_categories_command(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ret = main(["categories"])
        self.assertEqual(ret, 0)
        out = buf.getvalue()
        self.assertIn(self.first_cam["category"], out)

    def test_cli_cone_command_valid(self):
        cam_id = self.first_cam["id"]
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ret = main(["cone", cam_id, "--range", "1.5"])
        self.assertEqual(ret, 0)
        geojson = json.loads(buf.getvalue())
        self.assertEqual(geojson["type"], "Feature")
        self.assertEqual(geojson["geometry"]["type"], "Polygon")
        self.assertEqual(geojson["properties"]["id"], cam_id)

    def test_cli_cone_command_missing_id(self):
        buf_err = io.StringIO()
        with contextlib.redirect_stderr(buf_err):
            ret = main(["cone", "unknown-cam-id-xyz-999"])
        self.assertEqual(ret, 1)
        self.assertIn("not found", buf_err.getvalue())

    def test_live_digitraffic_skips_malformed_features_and_presets(self):
        WorldCams._live_cache_cams = None
        WorldCams._live_cache_ts = 0.0
        payload = {
            "features": [
                None,
                {"properties": {"id": "C01500", "presets": [{"id": "C0150001"}]}, "geometry": {"coordinates": [None, 60.1]}},
                {
                    "properties": {"id": "C01501", "name": "Test", "presets": [None, {"id": "C0150101", "presentationName": "North"}]},
                    "geometry": {"coordinates": [24.94, 60.17]},
                },
            ]
        }
        with patch.object(WorldCams, "live_digitraffic", return_value=payload):
            cams = WorldCams.live_digitraffic_cams()
        self.assertEqual(len(cams), 1)
        self.assertEqual(cams[0]["id"], "fi-C0150101")


if __name__ == "__main__":
    unittest.main()
