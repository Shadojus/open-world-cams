from __future__ import annotations

import argparse
import json
import re
import sys
from typing import List, Optional

from .client import WorldCams, cone_geometry


def build_parser() -> argparse.ArgumentParser:
    root_common = argparse.ArgumentParser(add_help=False)
    root_common.add_argument(
        "--json",
        action="store_true",
        default=False,
        help="Output results in JSON format",
    )
    root_common.add_argument(
        "--live",
        action="store_true",
        default=False,
        help="Merge live Digitraffic stations (5-minute cache)",
    )
    root_common.add_argument(
        "--data",
        type=str,
        default=None,
        help="Path to custom cams.json dataset",
    )

    sub_common = argparse.ArgumentParser(add_help=False)
    sub_common.add_argument(
        "--json",
        action="store_true",
        default=argparse.SUPPRESS,
        help="Output results in JSON format",
    )
    sub_common.add_argument(
        "--live",
        action="store_true",
        default=argparse.SUPPRESS,
        help="Merge live Digitraffic stations (5-minute cache)",
    )
    sub_common.add_argument(
        "--data",
        type=str,
        default=argparse.SUPPRESS,
        help="Path to custom cams.json dataset",
    )

    parser = argparse.ArgumentParser(
        prog="world-cams",
        description="Curated global directory of officially published public webcams.",
        parents=[root_common],
    )

    subparsers = parser.add_subparsers(dest="command", help="Available subcommands")

    # Command: near LAT LON (or LAT,LON) [--radius KM] [--category C] [--limit N]
    near_parser = subparsers.add_parser(
        "near",
        parents=[sub_common],
        help="Find cameras near geographic coordinates (LAT LON or LAT,LON)",
    )
    near_parser.add_argument(
        "coords",
        nargs="+",
        help="Coordinates as 'LAT LON' or 'LAT,LON'",
    )
    near_parser.add_argument(
        "--radius",
        type=float,
        default=50.0,
        help="Search radius in kilometers (default: 50.0)",
    )
    near_parser.add_argument(
        "--category",
        type=str,
        default=None,
        help="Filter by category (TRAFFIC, MOUNTAIN, VOLCANO, COAST, OBSERVATORY, PARK, WATERWAY, OTHER)",
    )
    near_parser.add_argument(
        "--limit",
        type=int,
        default=20,
        help="Maximum results to return (default: 20)",
    )

    # Command: search QUERY [--category C] [--country CO] [--limit N]
    search_parser = subparsers.add_parser(
        "search",
        parents=[sub_common],
        help="Search cameras by text query",
    )
    search_parser.add_argument("query", nargs="?", default="", type=str, help="Search query (substring match)")
    search_parser.add_argument(
        "--category",
        type=str,
        default=None,
        help="Filter by category",
    )
    search_parser.add_argument(
        "--country",
        type=str,
        default=None,
        help="Filter by country code (e.g. FI, US, CL)",
    )
    search_parser.add_argument(
        "--limit",
        type=int,
        default=20,
        help="Maximum results to return (default: 20)",
    )

    # Command: cone ID [--range KM]
    cone_parser = subparsers.add_parser(
        "cone",
        parents=[sub_common],
        help="Generate GeoJSON viewing cone Polygon for a camera",
    )
    cone_parser.add_argument("id", type=str, help="Camera identifier")
    cone_parser.add_argument(
        "--range",
        type=float,
        default=1.0,
        help="Viewing cone range in kilometers (default: 1.0)",
    )

    # Command: categories
    subparsers.add_parser(
        "categories",
        parents=[sub_common],
        help="List camera categories and counts",
    )

    return parser


def _parse_coords(raw: List[str]) -> Optional[tuple[float, float]]:
    if len(raw) == 1 and "," in raw[0]:
        parts = raw[0].split(",")
        if len(parts) != 2 or not parts[0].strip() or not parts[1].strip():
            return None
        try:
            lat, lon = float(parts[0]), float(parts[1])
        except ValueError:
            return None
    elif len(raw) == 2:
        try:
            lat, lon = float(raw[0]), float(raw[1])
        except ValueError:
            return None
    else:
        return None
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return None
    return lat, lon


def main(argv: Optional[List[str]] = None) -> int:
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    normalized_argv: List[str] = []
    for tok in raw_argv:
        if re.match(r"^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$", tok):
            normalized_argv.extend(tok.split(",", 1))
        else:
            normalized_argv.append(tok)
    parser = build_parser()
    args = parser.parse_args(normalized_argv)

    if not args.command:
        parser.print_help()
        return 0

    cams = WorldCams(path=args.data, live=bool(getattr(args, "live", False)))

    if args.command == "near":
        parsed = _parse_coords(args.coords)
        if parsed is None:
            sys.stderr.write("Error: Invalid coordinates. Use 'near <lat> <lon>' or 'near <lat>,<lon>'.\n")
            return 2
        lat, lon = parsed
        results = cams.near(
            lat=lat,
            lon=lon,
            radius_km=args.radius,
            category=args.category,
            limit=args.limit,
        )
        if args.json:
            print(json.dumps(results, indent=2))
        else:
            if not results:
                print(f"No cameras found within {args.radius} km of ({lat}, {lon}).")
            else:
                print(f"Found {len(results)} camera(s) near ({lat}, {lon}):")
                for c in results:
                    dist = c.get("distanceKm", 0.0)
                    cat = c.get("category", "")
                    country = c.get("country", "")
                    print(f"  [{c['id']}] {c['name']} ({dist:.3f} km) [{cat}] - {country}")
        return 0

    elif args.command == "search":
        results = cams.search(
            q=args.query,
            category=args.category,
            country=args.country,
            limit=args.limit,
        )
        if args.json:
            print(json.dumps(results, indent=2))
        else:
            if not results:
                print(f"No cameras matching '{args.query}'.")
            else:
                print(f"Found {len(results)} camera(s) matching '{args.query}':")
                for c in results:
                    cat = c.get("category", "")
                    country = c.get("country", "")
                    print(f"  [{c['id']}] {c['name']} [{cat}] - {country}")
        return 0

    elif args.command == "cone":
        cam = cams.get(args.id)
        if not cam:
            sys.stderr.write(f"Error: Camera '{args.id}' not found.\n")
            return 1
        feature = cone_geometry(cam, range_km=args.range)
        print(json.dumps(feature, indent=2))
        return 0

    elif args.command == "categories":
        counts = cams.categories()
        if args.json:
            print(json.dumps(counts, indent=2))
        else:
            print("Camera counts by category:")
            for cat, count in sorted(counts.items()):
                print(f"  {cat}: {count}")
        return 0

    return 0


if __name__ == "__main__":
    sys.exit(main())
