#include <errno.h>
#include <grp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#ifndef PINNED_NODE
#define PINNED_NODE "/opt/neryth/bin/node-22.13.0"
#endif
#ifndef PINNED_CONTROLLER
#define PINNED_CONTROLLER "/opt/neryth/libexec/neryth-ai-eval-release-v1.cjs"
#endif
#ifndef PINNED_DOCKER_CONFIG
#define PINNED_DOCKER_CONFIG "/private/etc/neryth/ai-quality/docker-config"
#endif
#ifndef PINNED_SERVICE_TMPDIR
#define PINNED_SERVICE_TMPDIR "/private/var/lib/neryth-ai-eval/tmp"
#endif
#ifndef NERYTH_AI_EVAL_SERVICE_UID
#define NERYTH_AI_EVAL_SERVICE_UID 0
#endif
#ifndef NERYTH_AI_EVAL_SERVICE_GID
#define NERYTH_AI_EVAL_SERVICE_GID 0
#endif
#ifdef NERYTH_AI_EVAL_TEST_SUPPLEMENTARY_GROUP_COUNT
#define NERYTH_AI_EVAL_GROUP_COUNT() NERYTH_AI_EVAL_TEST_SUPPLEMENTARY_GROUP_COUNT
#else
#define NERYTH_AI_EVAL_GROUP_COUNT() getgroups(0, NULL)
#endif

int main(int argc, char **argv) {
    char **child_argv;
    char *const child_env[] = {
        "DOCKER_CONFIG=" PINNED_DOCKER_CONFIG,
        "HOME=/nonexistent",
        "LANG=C",
        "LC_ALL=C",
        "PATH=/usr/bin:/bin",
        "TMPDIR=" PINNED_SERVICE_TMPDIR,
        "TZ=UTC",
        NULL
    };
    int index;

    if (argc < 2) {
        fputs("AI evaluator wrapper refused unsafe identity or missing command\n", stderr);
        return 126;
    }
#ifdef NERYTH_AI_EVAL_TEST_DIRECT
    if (getuid() != (uid_t)NERYTH_AI_EVAL_SERVICE_UID
            || geteuid() != (uid_t)NERYTH_AI_EVAL_SERVICE_UID
            || getgid() != (gid_t)NERYTH_AI_EVAL_SERVICE_GID
            || getegid() != (gid_t)NERYTH_AI_EVAL_SERVICE_GID
            || NERYTH_AI_EVAL_GROUP_COUNT() != 0) {
        fputs("AI evaluator wrapper refused a non-service test identity\n", stderr);
        return 126;
    }
#else
    if (getuid() != 0 || geteuid() != 0 || getgid() != 0 || getegid() != 0
            || NERYTH_AI_EVAL_GROUP_COUNT() != 0
            || NERYTH_AI_EVAL_SERVICE_UID <= 0 || NERYTH_AI_EVAL_SERVICE_UID >= 500
            || NERYTH_AI_EVAL_SERVICE_GID <= 0 || NERYTH_AI_EVAL_SERVICE_GID >= 500
            || setgroups(0, NULL) != 0
            || setgid((gid_t)NERYTH_AI_EVAL_SERVICE_GID) != 0
            || setuid((uid_t)NERYTH_AI_EVAL_SERVICE_UID) != 0
            || getuid() != (uid_t)NERYTH_AI_EVAL_SERVICE_UID
            || geteuid() != (uid_t)NERYTH_AI_EVAL_SERVICE_UID
            || getgid() != (gid_t)NERYTH_AI_EVAL_SERVICE_GID
            || getegid() != (gid_t)NERYTH_AI_EVAL_SERVICE_GID
            || NERYTH_AI_EVAL_GROUP_COUNT() != 0) {
        fputs("AI evaluator wrapper failed the root-to-service identity drop\n", stderr);
        return 126;
    }
#endif
    child_argv = calloc((size_t)argc + 2U, sizeof(char *));
    if (child_argv == NULL) {
        return 126;
    }
    child_argv[0] = (char *)PINNED_NODE;
    child_argv[1] = (char *)PINNED_CONTROLLER;
    for (index = 1; index < argc; index += 1) {
        child_argv[index + 1] = argv[index];
    }
    child_argv[argc + 1] = NULL;

    execve(PINNED_NODE, child_argv, child_env);
    fprintf(stderr, "AI evaluator wrapper exec failed: %s\n", strerror(errno));
    free(child_argv);
    return 126;
}
