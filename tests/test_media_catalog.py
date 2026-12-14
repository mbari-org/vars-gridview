"""MediaCatalog: cached media and images per video reference, constraint resolution."""

from uuid import UUID

from vars_gridview.services.media_catalog import ImageRef, MediaCatalog, choose_image

VR1 = UUID(int=1)
VR2 = UUID(int=2)
IM1 = UUID(int=11)
IM2 = UUID(int=12)


class _Response:
    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._payload


def _image(uuid, moment, fmt="image/png", width=1920, height=1080, url="u"):
    return {
        "image_reference_uuid": str(UUID(int=uuid)),
        "imaged_moment_uuid": str(moment),
        "format": fmt,
        "width_pixels": width,
        "height_pixels": height,
        "url": url,
    }


class _Annosaurus:
    def __init__(self, images):
        self.images = images
        self.calls: list[tuple] = []

    def get_images_by_video_reference(self, uuid, limit, offset=0):
        self.calls.append(("images", uuid, limit, offset))
        return _Response(self.images.get(uuid, [])[offset : offset + limit])

    def get_imaged_moment_by_image_reference(self, uuid):
        self.calls.append(("moment", uuid))
        if uuid == "missing":
            return _Response({}, 404)
        return _Response({"uuid": str(IM1)})


class _VampireSquid:
    def __init__(self):
        self.calls: list[tuple] = []

    def get_media_by_video_reference(self, uuid):
        self.calls.append(("media", uuid))
        if uuid == str(VR2):
            return _Response({}, 500)
        return _Response(
            {
                "video_reference_uuid": uuid,
                "video_sequence_name": "Doc Ricketts 1500",
                "camera_id": "Doc Ricketts",
                "uri": "http://m3/video.mov",
                "container": "video/quicktime",
                "width": 1920,
                "height": 1080,
                "start_timestamp": "2023-09-26T21:30:35Z",
            }
        )

    def get_media_by_video_sequence(self, name):
        self.calls.append(("sequence", name))
        if name == "none":
            return _Response([], 404)
        return _Response(
            [{"video_reference_uuid": str(VR1), "video_sequence_name": name}]
        )

    def get_video_sequences_by_camera(self, camera_id):
        return _Response(
            [
                {
                    "videos": [
                        {"video_references": [{"uuid": str(VR1)}, {"uuid": str(VR2)}]}
                    ]
                }
            ]
        )


def test_choose_image_prefers_png_then_area_then_uuid():
    jpeg_big = ImageRef.from_json(_image(1, IM1, "image/jpeg", 3840, 2160))
    png_small = ImageRef.from_json(_image(2, IM1, "image/png", 720, 486))
    png_big_b = ImageRef.from_json(_image(4, IM1, "image/png", 1920, 1080))
    png_big_a = ImageRef.from_json(_image(3, IM1, "image/png", 1920, 1080))
    assert choose_image([jpeg_big, png_small]) == png_small
    assert choose_image([png_small, png_big_b, png_big_a]) == png_big_a
    assert choose_image([jpeg_big]) == jpeg_big
    assert choose_image([]) is None


def test_choose_image_skips_images_without_url_and_unknown_size_ranks_last():
    no_url = ImageRef.from_json(_image(1, IM1, url=None))
    unknown = ImageRef.from_json(_image(2, IM1, width=None, height=None))
    sized = ImageRef.from_json(_image(3, IM1, width=10, height=10))
    assert choose_image([no_url]) is None
    assert choose_image([unknown, sized]) == sized


def test_media_and_images_cached_per_video_reference():
    anno = _Annosaurus({str(VR1): [_image(1, IM1), _image(2, IM2, "image/jpeg")]})
    vam = _VampireSquid()
    catalog = MediaCatalog(anno, vam)

    media = catalog.video_media([VR1, VR2])
    assert media[VR1].width == 1920 and media[VR1].uri == "http://m3/video.mov"
    assert media[VR2] is None
    catalog.video_media([VR1])
    assert vam.calls.count(("media", str(VR1))) == 1
    catalog.video_media([VR2])  # a failed fetch is not cached
    assert vam.calls.count(("media", str(VR2))) == 2

    catalog.load_images([VR1])
    catalog.load_images([VR1])
    assert [c for c in anno.calls if c[0] == "images"] == [
        ("images", str(VR1), 5000, 0)
    ]
    assert catalog.framegrab_for(IM1).uuid == UUID(int=1)
    assert catalog.framegrab_for(IM2).format == "image/jpeg"
    assert catalog.framegrab_for(UUID(int=99)) is None


def test_images_page_until_short_page(monkeypatch):
    monkeypatch.setattr("vars_gridview.services.media_catalog.IMAGE_PAGE_SIZE", 2)
    anno = _Annosaurus({str(VR1): [_image(i, IM1) for i in range(1, 6)]})
    catalog = MediaCatalog(anno, _VampireSquid())
    catalog.load_images([VR1])
    assert len(catalog.moment_images(IM1)) == 5
    assert [c[3] for c in anno.calls] == [0, 2, 4]


def test_resolve_sequences_and_cameras():
    vam = _VampireSquid()
    catalog = MediaCatalog(_Annosaurus({}), vam)
    assert catalog.video_references_for_sequences(["Doc Ricketts 1500", "none"]) == {
        VR1
    }
    assert catalog.video_references_for_cameras(["Doc Ricketts"]) == {VR1, VR2}


def test_resolve_image_references_to_moments():
    catalog = MediaCatalog(_Annosaurus({}), _VampireSquid())
    assert catalog.imaged_moments_for_images(["ir", "missing"]) == {IM1}
