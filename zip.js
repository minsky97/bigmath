/*
 * zip 파일 읽기 (압축 안 함 / deflate). 파일 전체를 메모리에 올리지 않고 항목마다 잘라 읽는다.
 * Windows "압축(zip) 폴더", macOS "압축", make_ipad_zip.py 로 만든 zip 을 모두 읽는다.
 */
(function (root) {
  "use strict";
  function u16(v, o) { return v.getUint16(o, true); }
  function u32(v, o) { return v.getUint32(o, true); }
  function readBytes(blob, start, len) {
    return blob.slice(start, start + len).arrayBuffer().then(function (b) { return new DataView(b); });
  }
  var utf8 = new TextDecoder("utf-8", { fatal: true }), legacy = null;
  try { legacy = new TextDecoder("euc-kr"); } catch (e) { /* 없으면 utf-8 만 */ }
  function decodeName(bytes, isUtf8) {
    if (isUtf8) return new TextDecoder("utf-8").decode(bytes);
    try { return utf8.decode(bytes); } catch (e) { return legacy ? legacy.decode(bytes) : new TextDecoder("utf-8").decode(bytes); }
  }

  // 결과: [{name, size, method, blob()}]
  function list(file) {
    var tail = Math.min(file.size, 65557);
    return readBytes(file, file.size - tail, tail).then(function (v) {
      var eocd = -1;
      for (var i = v.byteLength - 22; i >= 0; i--) if (u32(v, i) === 0x06054b50) { eocd = i; break; }
      if (eocd < 0) throw new Error("zip 파일이 아니거나 손상되었습니다.");
      var count = u16(v, eocd + 10), cdSize = u32(v, eocd + 12), cdOff = u32(v, eocd + 16);
      if (count === 0xffff || cdOff === 0xffffffff) return zip64(file, file.size - tail + eocd);
      return central(file, cdOff, cdSize, count);
    });
  }
  function zip64(file, eocdPos) {
    return readBytes(file, eocdPos - 20, 20).then(function (v) {
      if (u32(v, 0) !== 0x07064b50) throw new Error("zip 파일을 읽을 수 없습니다 (ZIP64).");
      var off = Number(v.getBigUint64(8, true));
      return readBytes(file, off, 56);
    }).then(function (v) {
      if (u32(v, 0) !== 0x06064b50) throw new Error("zip 파일을 읽을 수 없습니다 (ZIP64).");
      return central(file, Number(v.getBigUint64(48, true)), Number(v.getBigUint64(40, true)), Number(v.getBigUint64(32, true)));
    });
  }
  function central(file, off, size, count) {
    return readBytes(file, off, size).then(function (v) {
      var out = [], p = 0;
      for (var n = 0; n < count && p + 46 <= v.byteLength; n++) {
        if (u32(v, p) !== 0x02014b50) throw new Error("zip 목록이 손상되었습니다.");
        var flags = u16(v, p + 8), method = u16(v, p + 10);
        var csize = u32(v, p + 20), usize = u32(v, p + 24);
        var nlen = u16(v, p + 28), xlen = u16(v, p + 30), clen = u16(v, p + 32), local = u32(v, p + 42);
        var nameBytes = new Uint8Array(v.buffer, v.byteOffset + p + 46, nlen);
        var name = decodeName(nameBytes, flags & 0x800);
        var x = p + 46 + nlen, xend = x + xlen;
        while (x + 4 <= xend) {                          // 추가 정보: ZIP64 크기, 유니코드 이름
          var id = u16(v, x), len = u16(v, x + 2), q = x + 4;
          if (id === 0x0001) {
            if (usize === 0xffffffff) { usize = Number(v.getBigUint64(q, true)); q += 8; }
            if (csize === 0xffffffff) { csize = Number(v.getBigUint64(q, true)); q += 8; }
            if (local === 0xffffffff) { local = Number(v.getBigUint64(q, true)); }
          } else if (id === 0x7075 && len > 5) {
            name = new TextDecoder("utf-8").decode(new Uint8Array(v.buffer, v.byteOffset + x + 9, len - 5));
          }
          x += 4 + len;
        }
        p = xend + clen;
        name = name.replace(/\\/g, "/");
        if (name.slice(-1) === "/") continue;            // 폴더 항목
        out.push(entry(file, name, method, csize, usize, local, flags));
      }
      return out;
    });
  }
  function entry(file, name, method, csize, usize, local, flags) {
    return {
      name: name, size: usize,
      blob: function (type) {
        if (flags & 1) return Promise.reject(new Error("암호가 걸린 zip 은 읽을 수 없습니다."));
        return readBytes(file, local, 30).then(function (v) {
          var start = local + 30 + u16(v, 26) + u16(v, 28), data = file.slice(start, start + csize);
          if (method === 0) return data.slice(0, data.size, type);
          if (method !== 8) throw new Error(name + ": 지원하지 않는 압축 방식입니다.");
          if (typeof DecompressionStream === "undefined") throw new Error("이 기기의 사파리가 오래되어 압축된 zip 을 풀 수 없습니다. iPadOS 를 업데이트하세요.");
          var stream = data.stream().pipeThrough(new DecompressionStream("deflate-raw"));
          return new Response(stream).blob().then(function (b) { return b.slice(0, b.size, type); });
        });
      }
    };
  }

  root.BMZip = { list: list };
})(typeof self !== "undefined" ? self : this);
