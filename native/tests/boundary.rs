//! The C++ exception boundary (native/cpp/boundary.hpp): a wrapper whose C function
//! throws a C++ exception returns a zero value, and the calling thread's flag and
//! message hold the exception until the binding takes it.

use std::ffi::CStr;
use std::{ptr, slice, thread};

use duckdb_bun_shim::boundary::{dbs_capi_table, dbs_exception_flag, dbs_take_exception};
use libduckdb_sys as ffi;

unsafe extern "C" {
    fn dbs_cxx_get_bignum(value: ffi::duckdb_value, out: *mut ffi::duckdb_bignum);
}

/// Calls the wrapper of `duckdb_get_bignum` for a VARCHAR value of `text` and
/// returns the bytes of its result. DuckDB casts the value, and throws a C++
/// exception when `text` is not a number.
fn get_bignum(text: &CStr) -> Option<Vec<u8>> {
    let mut out = ffi::duckdb_bignum {
        data: ptr::dangling_mut(),
        size: 1,
        is_negative: true,
    };
    // SAFETY: `text` is NUL-terminated, both pointers are valid for the call, and the
    // value is destroyed once, after its last use.
    unsafe {
        let mut value = ffi::duckdb_create_varchar(text.as_ptr());
        dbs_cxx_get_bignum(value, &mut out);
        ffi::duckdb_destroy_value(&mut value);
    }
    if out.data.is_null() {
        assert_eq!((out.size, out.is_negative), (0, false), "a zero value");
        return None;
    }
    // SAFETY: `data` holds `size` bytes from duckdb_malloc, freed once after the copy.
    unsafe {
        let bytes = slice::from_raw_parts(out.data, out.size as usize).to_vec();
        ffi::duckdb_free(out.data.cast());
        Some(bytes)
    }
}

/// The calling thread's flag.
fn flag() -> i32 {
    // SAFETY: the flag is a live thread-local of the calling thread.
    unsafe { *dbs_exception_flag() }
}

/// Takes the calling thread's exception message.
fn take() -> Option<String> {
    let message = dbs_take_exception();
    if message.is_null() {
        return None;
    }
    // SAFETY: a NUL-terminated string from duckdb_malloc, freed once below.
    let text = unsafe { CStr::from_ptr(message) }
        .to_string_lossy()
        .into_owned();
    // SAFETY: allocated with duckdb_malloc and not used after this.
    unsafe { ffi::duckdb_free(message.cast()) };
    Some(text)
}

#[test]
fn a_caught_exception_sets_the_flag_until_taken() {
    assert_eq!(get_bignum(c"7"), Some(vec![7]));
    assert_eq!(flag(), 0);

    // DuckDB throws an InvalidInputException for text that is not a number; the
    // wrapper writes a zero value.
    assert_eq!(get_bignum(c"abc"), None);
    assert_eq!(flag(), 1);
    let message = take().expect("the exception has a message");
    assert!(
        message.contains(r#""exception_type":"Invalid Input""#),
        "{message}"
    );
    assert!(
        message.contains("Could not convert string 'abc' to BIGNUM"),
        "{message}"
    );
    assert_eq!(flag(), 0);
    assert_eq!(take(), None);

    // A later exception replaces an untaken one.
    get_bignum(c"first");
    get_bignum(c"second");
    assert!(take().unwrap().contains("'second'"));
}

#[test]
fn each_thread_has_its_own_flag() {
    get_bignum(c"outer");
    assert_eq!(flag(), 1);
    let other = thread::spawn(|| {
        let before = flag();
        get_bignum(c"inner");
        (before, take())
    })
    .join()
    .unwrap();
    assert_eq!(other.0, 0);
    assert!(other.1.unwrap().contains("'inner'"));
    assert!(take().unwrap().contains("'outer'"));
}

#[test]
fn the_table_holds_every_wrapper() {
    let mut count = 0usize;
    // SAFETY: `count` is writable.
    let table = unsafe { dbs_capi_table(&mut count) };
    assert!(count > 500, "{count} wrappers");
    // SAFETY: the table holds `count` entries.
    let entries = unsafe { slice::from_raw_parts(table, count) };
    assert!(entries.iter().all(|entry| !entry.is_null()));
    assert!(entries.contains(&(dbs_cxx_get_bignum as *const std::ffi::c_void)));
}
