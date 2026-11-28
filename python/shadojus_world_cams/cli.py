from __future__ import annotations

import argparse
import json
import sys
from typing import List, Optional

from .client import WorldCams, cone_geometry


def build_parser() -> argparse.ArgumentParser:
    common_parser = argparse.ArgumentParser(add_help=False)
    common_parser.add_argument(
        "--json",
        action="store_true",
        help="Output results in JSON format",
    )
    common_parser.add_argument(
        "--data",
        type=str,
        default=None,
        help="Path to custom cams.json dataset",
    )

    parser = argparse.ArgumentParser(
        prog="world-cams",
        description="Curated global directory of officially published public webcams.",
        parents=[common_parser],
    )

    subparsers = parser.add_subparsers(dest="command", help="Available subcommands")

    # Command: near LAT LON [--radius KM] [--category C] [--limit N]
    near_parser = subparsers.add_parser(
        "near",
        parents=[common_parser],
        help="Find cameras near geographic coordinates",
    )
    near_parser.add_argument("lat", type=float, help="Latitude (-90 to 90)")
    near_parser.add_argument("lon", type=float, help="Longitude (-180 to 180)")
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
        help="Filter by category (TRAFFIC, MOUNTAIN, VOLCANO, COAST, OBSERVATORY, PARK, WATERWAY)",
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
        parents=[common_parser],
        help="Search cameras by text query",
    )
    search_parser.add_argument("query", type=str, help="Search query (substring match)")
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
        parents=[common_parser],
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
        parents=[common_parser],
        help="List camera categories and counts",
    )

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if not args.command:
        parser.print_help()
        return 0

    cams = WorldCams(path=args.data)

    if args.command == "near":
        results = cams.near(
            lat=args.lat,
            lon=args.lon,
            radius_km=args.radius,
            category=args.category,
            limit=args.limit,
        )
        if args.json:
            print(json.dumps(results, indent=2))
        else:
            if not results:
                print(f"No cameras found within {args.radius} km of ({args.lat}, {args.lon}).")
            else:
                print(f"Found {len(results)} camera(s) near ({args.lat}, {args.lon}):")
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
