use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src/macos_panel.m");

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "macos" {
        return;
    }

    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR missing"));
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let src_path = manifest_dir.join("src").join("macos_panel.m");
    let obj_path = out_dir.join("macos_panel.o");
    let lib_path = out_dir.join("libtuff_macos_panel.a");

    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    let darwin_arch = match target_arch.as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        other => panic!("Unsupported macOS target arch: {other}"),
    };

    let cc = env::var("CC").unwrap_or_else(|_| "clang".to_string());
    let opt_level = if env::var("PROFILE").as_deref() == Ok("release") {
        "-Oz"
    } else {
        "-O1"
    };

    let compile_status = Command::new(&cc)
        .arg("-c")
        .arg("-fobjc-arc")
        .arg("-fPIC")
        .arg(opt_level)
        .arg("-arch")
        .arg(darwin_arch)
        .arg("-mmacosx-version-min=13.0")
        .arg("-Wall")
        .arg("-Wextra")
        .arg("-Werror")
        .arg("-Wno-unused-parameter")
        .arg(&src_path)
        .arg("-o")
        .arg(&obj_path)
        .status()
        .unwrap_or_else(|err| panic!("Failed to spawn Objective-C compiler `{cc}`: {err}"));

    if !compile_status.success() {
        panic!("Objective-C compilation failed for {}", src_path.display());
    }

    let ar = env::var("AR").unwrap_or_else(|_| "ar".to_string());
    let archive_status = Command::new(&ar)
        .arg("rcs")
        .arg(&lib_path)
        .arg(&obj_path)
        .status()
        .unwrap_or_else(|err| panic!("Failed to spawn archiver `{ar}`: {err}"));

    if !archive_status.success() {
        panic!("Failed to archive {}", lib_path.display());
    }

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=tuff_macos_panel");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=CoreGraphics");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=dylib=objc");
}
