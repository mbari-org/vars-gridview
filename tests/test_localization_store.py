"""LocalizationStore: rows plus media become models grouped by the media shown."""

from uuid import UUID

import pytest
from fake_media import VIDEO_REFERENCE, FakeCatalog, image, parsed_row, video

from vars_gridview.lib.annotation.localization import FrameSize
from vars_gridview.services.localization_store import LocalizationStore, enrich_rows

MOMENT = UUID("22222222-2222-2222-2222-222222222222")


def _store(rows, catalog):
    enriched = enrich_rows(rows, catalog)
    store = LocalizationStore()
    store.map_metadata(enriched)
    store.extract_localizations(enriched)
    return enriched, store


def test_framegrab_moment_binds_boxes_to_the_chosen_png():
    png = image(MOMENT, width=4000, height=3000)
    jpeg = image(
        MOMENT,
        format="image/jpeg",
        url="https://example.org/x.jpg",
        width=8000,
        height=6000,
    )
    catalog = FakeCatalog([video()], [jpeg, png])
    rows = [
        parsed_row(imaged_moment_uuid=MOMENT),
        parsed_row(imaged_moment_uuid=MOMENT),
    ]

    enriched, store = _store(rows, catalog)

    assert catalog.loaded == [{VIDEO_REFERENCE}]
    assert {r.image_reference_uuid for r in enriched} == {png.uuid}  # PNG wins (R2.2)
    ((key, group),) = store.association_groups.items()
    assert key == (MOMENT, png.uuid) and len(group) == 2
    box = group[0]
    assert box.frame == FrameSize(4000, 3000)
    assert (box.x, box.y, box.width, box.height) == (400, 600, 200, 300)
    assert store.image_reference_urls[png.uuid] == png.url


def test_moment_without_framegrab_binds_to_the_video_frame():
    catalog = FakeCatalog([video()])
    _rows, store = _store([parsed_row(imaged_moment_uuid=MOMENT)], catalog)
    ((key, group),) = store.association_groups.items()
    assert key == (MOMENT, None)
    assert group[0].frame == FrameSize(1920, 1080)
    video_data = store.moment_video_data[MOMENT]
    assert video_data["video_uri"] == "https://example.org/video.mp4"
    assert video_data["video_sequence_name"] == "Coral Observatory 202309"


def test_framegrab_without_size_uses_the_video_size():
    catalog = FakeCatalog([video()], [image(MOMENT, width=None, height=None)])
    _rows, store = _store([parsed_row(imaged_moment_uuid=MOMENT)], catalog)
    (group,) = store.association_groups.values()
    assert group[0].frame == FrameSize(1920, 1080)


@pytest.mark.parametrize(
    "media",
    [
        None,  # video reference not found
        video(start_timestamp=None),
        video(video_sequence_name=None),
        video(width=None, height=None),  # no frame size and no framegrab
    ],
)
def test_rows_without_usable_media_are_skipped(media):
    catalog = FakeCatalog([media] if media else [])
    _rows, store = _store([parsed_row(imaged_moment_uuid=MOMENT)], catalog)
    assert store.association_groups == {}


def test_duplicate_rows_make_one_model_and_observations_are_shared():
    row = parsed_row(imaged_moment_uuid=MOMENT)
    other = parsed_row(imaged_moment_uuid=MOMENT, observation_uuid=row.observation_uuid)
    _rows, store = _store([row, row, other], FakeCatalog([video()]))
    (group,) = store.association_groups.values()
    assert len(group) == 2
    assert group[0].observation is group[1].observation
    assert len(store.observations) == 1


def test_observation_with_no_group_keeps_its_box():
    # VARS leaves the group null on many observations; their boxes still show.
    row = parsed_row(imaged_moment_uuid=MOMENT, observation_group="null")
    _rows, store = _store([row], FakeCatalog([video()]))
    assert store.observations[row.observation_uuid].group == ""
    assert sum(len(g) for g in store.association_groups.values()) == 1


def test_ancillary_data_drops_missing_values():
    row = parsed_row(imaged_moment_uuid=MOMENT, depth_meters="1000.5")
    _rows, store = _store([row], FakeCatalog([video()]))
    assert store.moment_ancillary_data[MOMENT] == {
        "video_sequence_name": "Coral Observatory 202309",
        "depth_meters": 1000.5,
    }


def test_reset_for_query_keeps_cached_media():
    _rows, store = _store(
        [parsed_row(imaged_moment_uuid=MOMENT)], FakeCatalog([video()])
    )
    store.video_sequences_by_name["s"] = {"id": 1}
    store.reset_for_query()
    assert store.association_groups == {} and store.observations == {}
    assert store.video_sequences_by_name == {"s": {"id": 1}}


def test_non_bounding_box_rows_skipped():
    rows = [
        parsed_row(imaged_moment_uuid=MOMENT, localization_type="bounding_box"),
        parsed_row(imaged_moment_uuid=MOMENT, localization_type="point"),
        parsed_row(imaged_moment_uuid=MOMENT),  # type not selected: a box
    ]
    _rows, store = _store(rows, FakeCatalog([video()]))
    (group,) = store.association_groups.values()
    assert [b.uuid for b in group] == [
        rows[0].localization_uuid,
        rows[2].localization_uuid,
    ]
