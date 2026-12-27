#!/usr/bin/env python3
"""Read-only duplicate report. Use the web review screen for mutations."""

from plexwrapper import PlexWrapper


def main():
    plex = PlexWrapper()
    page = 1
    while True:
        items, more = plex.list_page(page)
        for item in items:
            if not item["ignored"]:
                print(item["library"], item.get("seriesTitle", ""), item["title"])
                for media in item["media"]:
                    for part in media["parts"]:
                        print("   ", part["size"], part["file"])
        if not more:
            break
        page += 1


if __name__ == "__main__":
    main()
